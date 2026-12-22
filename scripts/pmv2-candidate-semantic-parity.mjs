import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import preparation from "../services/backend/pb_hooks/program-model-v2-legacy-publication-preparation.cjs";
import materialization from "../services/backend/pb_hooks/program-model-v2-legacy-execution-materialization.cjs";
import publication from "../services/backend/pb_hooks/program-model-v2-legacy-publication-seal.cjs";
import history from "../services/backend/pb_hooks/program-model-v2-legacy-history.cjs";
import { inspectShadow } from "./pmv2-shadow.mjs";
import { buildIdentityLedger, verifyIdentityLedger } from "./pmv2-shadow-reconcile.mjs";
import {
  buildCandidatePayload,
  verifyCandidateDraft,
  assertCandidateAdditions,
} from "./pmv2-candidate-migrate.mjs";
import { buildLegacyIdentityClaims } from "./pmv2-legacy-identity-claims.mjs";
import { buildPublicationReconciliation } from "./pmv2-publication-plan.mjs";
import { readHistoryEvidence } from "./pmv2-legacy-history.mjs";
import { inspectEvidenceParity } from "./pmv2-evidence-parity.mjs";
import {
  inspectSessionEvidenceGraph,
  inspectComponentEvidence,
} from "./pmv2-semantic-evidence.mjs";

const { serialize } = domain;
const hash = (x) => createHash("sha256").update(serialize(x)).digest("hex");
const equal = (a, b) => serialize(a) === serialize(b);
class SemanticAuditError extends Error {}
const assert = (ok, message) => {
  if (!ok) throw new SemanticAuditError(message);
};
const sha = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const disabled = {
  importable: false,
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
  parityVerified: false,
  productionCutoverAllowed: false,
};

// Hash the actual stopped database, including additive V2 contents that the
// retention comparison deliberately counts rather than fingerprints.
export const fingerprint = (path) => {
  const info = lstatSync(path);
  assert(
    info.isFile() && !info.isSymbolicLink() && info.nlink === 1,
    "Independent standalone database required.",
  );
  // Read-only SQLite opens may leave an empty WAL and a bookkeeping SHM.
  // Neither contains uncheckpointed database content. A nonempty WAL or
  // rollback journal requires a new stopped, standalone backup.
  for (const suffix of ["-wal", "-shm", "-journal"])
    if (existsSync(path + suffix)) {
      const sidecar = lstatSync(path + suffix);
      assert(
        sidecar.isFile() &&
          !sidecar.isSymbolicLink() &&
          sidecar.nlink === 1 &&
          (suffix === "-shm" || (suffix === "-wal" && sidecar.size === 0)),
        "Stop PocketBase; standalone database required.",
      );
    }
  const fd = openSync(path, "r"),
    digest = createHash("sha256"),
    buffer = Buffer.alloc(1024 * 1024);
  try {
    let n;
    while ((n = readSync(fd, buffer, 0, buffer.length, null)) > 0)
      digest.update(buffer.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return digest.digest("hex");
};

// Independently check the materialized partition against original V1 rows,
// not just equivalence of two invocations of the migration record builder.
export const verifyDatedPartition = (path, payload) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const scoped = (table) =>
      db
        .prepare("SELECT * FROM paideuo_v2_" + table + " WHERE program=? ORDER BY id")
        .all(payload.programId);
    const published = scoped("published_executions"),
      historyRows = scoped("legacy_history"),
      archives = scoped("legacy_occurrence_evidence");
    const pub = new Map(published.map((r) => [r.reservation, r])),
      hist = new Map(historyRows.map((r) => [r.claim, r])),
      archive = new Map(archives.map((r) => [r.legacy_session_id, r]));
    assert(
      pub.size === published.length &&
        hist.size === historyRows.length &&
        archive.size === archives.length &&
        pub.size + hist.size === payload.occurrences.length &&
        archive.size === payload.occurrences.length,
      "Incomplete or duplicate dated execution partition.",
    );
    const rows = [],
      dispositions = {};
    for (const o of payload.occurrences) {
      const source = o.source.row,
        m = o.mapping,
        id = source.id;
      const snapshot = JSON.parse(source.prescription_snapshot);
      const archived = JSON.parse(archive.get(id)?.payload ?? "null");
      const a = pub.get(id),
        b = hist.get(id);
      assert(
        id === m.sourceId &&
          Boolean(a) !== Boolean(b) &&
          archived &&
          equal(archived.source.row, source),
        "Missing or overlapping dated occurrence.",
      );
      const kind =
        source.deleted === 1
          ? "suppress_deleted"
          : source.status === "skipped"
            ? "suppress_skipped"
            : source.status === "completed"
              ? "preserve_completed"
              : snapshot.sessionType === "rest"
                ? "preserve_rest"
                : "matched_planned_workout";
      if (a) {
        const actual = JSON.parse(a.snapshot);
        assert(
          kind === "matched_planned_workout" &&
            actual.executionId === id &&
            actual.programId === payload.programId &&
            actual.plannedLocalDate === source.scheduled_date &&
            actual.timezone === payload.model.timezone &&
            actual.members.length === 1 &&
            equal(actual.members[0].prescriptionSnapshot, snapshot) &&
            actual.executionEnabled === false &&
            actual.completionEnabled === false &&
            actual.offlineSyncAuthority === "unverified",
          "Published dated prescription semantics mismatch.",
        );
      } else {
        const actual = JSON.parse(b.payload);
        assert(
          kind !== "matched_planned_workout" &&
            b.id === id &&
            actual.executionId === id &&
            actual.disposition === kind &&
            actual.originalLocalDate === source.original_date &&
            actual.plannedLocalDate === source.scheduled_date &&
            actual.archivedSnapshotHash === hash(snapshot) &&
            equal(
              actual.componentKeys,
              snapshot.components.map((c) => c.key),
            ) &&
            actual.legacyState === (source.deleted === 1 ? "deleted" : source.status) &&
            actual.executionEnabled === false &&
            actual.completionEnabled === false &&
            actual.offlineSyncAuthority === "unverified",
          "Historical dated prescription semantics mismatch.",
        );
      }
      dispositions[kind] = (dispositions[kind] ?? 0) + 1;
      rows.push({
        id,
        kind,
        originalLocalDate: source.original_date,
        programLocalDate: source.program_date,
        scheduledLocalDate: source.scheduled_date,
        sourceHash: m.sourceHash,
        prescriptionHash: hash(snapshot),
      });
    }
    return {
      datedPartitionCount: rows.length,
      datedDispositions: dispositions,
      datedPartitionHash: hash(rows.sort((a, b) => a.id.localeCompare(b.id))),
    };
  } finally {
    db.close();
  }
};

const auditStages = new Set([
  "arguments",
  "shadow_file",
  "input_validation",
  "database_fingerprint",
  "retention",
  "source_shadow",
  "identity_ledger",
  "authoring",
  "identity_claims",
  "publication_plan",
  "publication_preparation",
  "execution_materialization",
  "publication_seal",
  "history_evidence",
  "history_seal",
  "candidate_readback",
  "addition_inventory",
  "dated_partition",
  "source_evidence_graph",
  "candidate_evidence_graph",
  "evidence_graph_compare",
  "source_component_evidence",
  "candidate_component_evidence",
  "component_evidence_compare",
  "final_retention",
  "final_fingerprint",
  "report",
]);
const safeDependencyErrors = new Map([
  ["Invalid legacy graph identity.", "invalid_legacy_graph_identity"],
  ["Unresolved legacy graph relation.", "unresolved_legacy_graph_relation"],
  ["Unresolved session graph ownership.", "unresolved_session_graph_ownership"],
  ["Invalid legacy completion array.", "invalid_legacy_completion_array"],
  ["invalid_relation_storage", "invalid_relation_storage"],
  ["invalid_relation_cardinality", "invalid_relation_cardinality"],
  ["Materialized legacy_history readback mismatch.", "history_readback_mismatch"],
]);

// Never print raw dependency messages, paths or SQL. A known stage, reason,
// and source-code frame are enough to locate the failing operation.
export const describeSemanticAuditFailure = (error, stage) => {
  const knownStage = auditStages.has(stage) ? stage : "unknown";
  const code =
    error instanceof SemanticAuditError
      ? "audit_assertion"
      : (safeDependencyErrors.get(error?.message) ??
        (error?.code === "ENOENT"
          ? "file_not_found"
          : error?.code === "EACCES" || error?.code === "EPERM"
            ? "file_access_denied"
            : error?.code === "ERR_SQLITE_ERROR"
              ? "sqlite_error"
              : error instanceof SyntaxError
                ? "invalid_json"
                : error instanceof TypeError
                  ? "invalid_value_shape"
                  : "dependency_error"));
  const frame =
    String(error?.stack ?? "")
      .split("\n")
      .slice(1)
      .map(
        (line) =>
          /^\s*at .*[/\\]((?:pmv2-[a-z-]+\.mjs|program-model-v2-[a-z-]+\.cjs):[0-9]+:[0-9]+)\)?$/.exec(
            line,
          )?.[1],
      )
      .find(Boolean) ?? null;
  return { stage: knownStage, reason: code, location: frame };
};

export const inspectCandidateSemanticParity = (opts, { onStage = () => {} } = {}) => {
  onStage("input_validation");
  assert(
    sha(opts.reviewedHistoryHash) && sha(opts.reviewedRetentionHash),
    "Reviewed history and retention SHA-256 values required.",
  );
  assert(opts.sourceStorage && opts.candidateStorage, "Both storage roots are mandatory.");
  onStage("database_fingerprint");
  const before = [fingerprint(opts.sourcePath), fingerprint(opts.candidatePath)];
  onStage("retention");
  const retained = inspectEvidenceParity(opts);
  assert(
    retained.retentionEvidenceVerified && retained.reportHash === opts.reviewedRetentionHash,
    "Reviewed retention evidence mismatch.",
  );
  onStage("source_shadow");
  const fresh = inspectShadow(opts.sourcePath, opts.programId);
  onStage("identity_ledger");
  const ledger = verifyIdentityLedger(opts.ledgerPath, buildIdentityLedger(fresh, opts.shadow));
  onStage("authoring");
  const payload = buildCandidatePayload(fresh, ledger);
  onStage("identity_claims");
  payload.identityClaims = buildLegacyIdentityClaims(opts.sourcePath, payload);
  onStage("publication_plan");
  payload.publicationPlan = buildPublicationReconciliation(fresh, payload);
  payload.publicationPlanHash = hash(payload.publicationPlan);
  const schedule = fresh.source.schedule[0].row,
    status = fresh.source.program[0].row.status;
  onStage("publication_preparation");
  payload.materializationPreparationHash = preparation.preparationRecords(
    payload,
    schedule,
    status,
    hash,
  ).report.publicationPreparationHash;
  onStage("execution_materialization");
  payload.publicationMaterializationHash = materialization.materializationRecords(
    payload,
    schedule,
    status,
    hash,
  ).report.executionIdentityMaterializationHash;
  onStage("publication_seal");
  const sealed = publication.publicationRecords(payload, schedule, status, hash);
  payload.historyPublicationHash = sealed.report.migrationPublicationHash;
  onStage("history_evidence");
  payload.historyEvidence = readHistoryEvidence(opts.sourcePath, payload);
  onStage("history_seal");
  const integrated = history.historyRecords(payload, sealed, hash);
  assert(
    integrated.report.legacyHistoryHash === opts.reviewedHistoryHash,
    "Reviewed legacy history hash mismatch.",
  );
  onStage("candidate_readback");
  const readback = verifyCandidateDraft(opts.candidatePath, payload);
  onStage("addition_inventory");
  assertCandidateAdditions(retained, readback);
  assert(
    retained.candidateProposedReservations === readback.publishedExecutionCount &&
      readback.legacyHistoryHash === opts.reviewedHistoryHash &&
      readback.legacyHistoryReadbackVerified,
    "Incomplete candidate history or reservation readback.",
  );
  onStage("dated_partition");
  const partition = verifyDatedPartition(opts.candidatePath, payload);
  onStage("source_evidence_graph");
  const sourceGraph = inspectSessionEvidenceGraph(opts.sourcePath, opts.programId);
  onStage("candidate_evidence_graph");
  const candidateGraph = inspectSessionEvidenceGraph(opts.candidatePath, opts.programId);
  onStage("evidence_graph_compare");
  assert(
    equal(sourceGraph, candidateGraph) &&
      sourceGraph.inventory.targetSessions === partition.datedPartitionCount &&
      sourceGraph.inventory.targetDirectLinks === readback.legacyEvidenceLinkCount,
    "Declared evidence graph parity mismatch.",
  );
  onStage("source_component_evidence");
  const sourceComponents = inspectComponentEvidence(opts.sourcePath, payload.occurrences);
  onStage("candidate_component_evidence");
  const candidateComponents = inspectComponentEvidence(opts.candidatePath, payload.occurrences);
  onStage("component_evidence_compare");
  assert(equal(sourceComponents, candidateComponents), "Component evidence semantics changed.");
  const blockers = [
    ...(Object.keys(sourceGraph.diagnostics).length
      ? ["unresolved_session_evidence_ownership"]
      : []),
    ...(Object.keys(sourceComponents.diagnostics).length
      ? ["unresolved_dated_component_references"]
      : []),
  ];
  onStage("final_retention");
  assert(
    inspectEvidenceParity(opts).reportHash === retained.reportHash,
    "Audit inputs changed during verification.",
  );
  onStage("final_fingerprint");
  assert(
    equal(before, [fingerprint(opts.sourcePath), fingerprint(opts.candidatePath)]),
    "Audit inputs changed during verification.",
  );
  onStage("report");
  const body = {
    schemaVersion: 1,
    kind: "pmv2_disposable_candidate_semantic_parity",
    programId: opts.programId,
    ledgerHash: ledger.ledgerHash,
    retentionReportHash: retained.reportHash,
    reviewedLegacyHistoryHash: opts.reviewedHistoryHash,
    migrationPublicationHash: readback.migrationPublicationHash,
    legacyIdentityCount: readback.identityClaimCount,
    publishedExecutionCount: readback.publishedExecutionCount,
    legacyHistoryCount: readback.legacyHistoryCount,
    authoringReadbackVerified: true,
    datedPartitionVerified: true,
    ...partition,
    declaredEvidenceGraphVerified: true,
    evidenceGraph: sourceGraph,
    knownComponentReferenceParityVerified: Object.keys(sourceComponents.diagnostics).length === 0,
    componentEvidence: sourceComponents,
    retentionEvidenceVerified: true,
    candidateSemanticParityVerified: blockers.length === 0,
    blockers,
    // This is database/candidate parity only; runtime and arbitrary JSON
    // semantics are not proven by a hash, and never grant authority.
    remainingGates: [
      "arbitrary_json_and_cue_semantics_not_verified",
      "runtime_consumer_parity_not_verified",
      "android_offline_evidence_not_verified",
      "cutover_and_rollback_not_rehearsed",
    ],
    ...disabled,
  };
  return { ...body, semanticParityHash: hash(body) };
};

export const parseArgs = (args) => {
  const keys = [
    "--snapshot",
    "--candidate",
    "--program",
    "--shadow",
    "--ledger",
    "--source-attachments",
    "--candidate-attachments",
    "--history-hash",
    "--retention-hash",
  ];
  const o = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    assert(
      keys.includes(key) && args[i + 1] && !args[i + 1].startsWith("--") && !Object.hasOwn(o, key),
      "Invalid semantic parity arguments.",
    );
    o[key] = args[i + 1];
  }
  assert(
    keys.every((k) => Object.hasOwn(o, k)) &&
      sha(o["--history-hash"]) &&
      sha(o["--retention-hash"]),
    "Both stopped databases, storage roots, shadow, ledger and reviewed hashes are required.",
  );
  return o;
};
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let stage = "arguments";
  try {
    const o = parseArgs(process.argv.slice(2));
    stage = "shadow_file";
    const report = inspectCandidateSemanticParity(
      {
        sourcePath: o["--snapshot"],
        candidatePath: o["--candidate"],
        programId: o["--program"],
        shadow: JSON.parse(readFileSync(o["--shadow"], "utf8")),
        ledgerPath: o["--ledger"],
        sourceStorage: o["--source-attachments"],
        candidateStorage: o["--candidate-attachments"],
        reviewedHistoryHash: o["--history-hash"],
        reviewedRetentionHash: o["--retention-hash"],
      },
      {
        onStage: (value) => {
          stage = value;
        },
      },
    );
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.candidateSemanticParityVerified) process.exitCode = 2;
  } catch (error) {
    // Raw SQLite or parsing failures may include private training records.
    const diagnostic = describeSemanticAuditFailure(error, stage);
    process.stderr.write(
      "Candidate semantic parity audit failed. " +
        JSON.stringify(diagnostic) +
        (error instanceof SemanticAuditError ? " " + error.message : "") +
        " Private details suppressed.\n",
    );
    process.exitCode = 1;
  }
}
