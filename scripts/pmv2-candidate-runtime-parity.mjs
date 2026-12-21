import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import consumer from "../services/backend/pb_hooks/program-model-v2-published-consumer.cjs";
import { inspectV2PublishedPlan } from "../apps/web/src/features/programs/v2PublishedPlanModel.ts";
import {
  fingerprint,
  inspectCandidateSemanticParity,
  parseArgs as semanticArgs,
} from "./pmv2-candidate-semantic-parity.mjs";

const digest = (x) => createHash("sha256").update(x).digest("hex");
const hash = (x) => digest(domain.serialize(x));
const equal = (a, b) => domain.serialize(a) === domain.serialize(b);
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const sha = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const trainingTypes = new Set(["climbing", "strength", "conditioning", "mobility", "other"]);

// Adapt only the exact read queries used by the production backend reader;
// never invoke a HTTP endpoint, migration, or mutation on either database.
const tables = new Set([
  "paideuo_programs",
  "paideuo_v2_published_executions",
  "paideuo_v2_execution_staging",
  "paideuo_v2_execution_reservations",
  "paideuo_v2_revisions",
]);
const adapter = (db) => ({
  findRecordsByFilter(table, filter, sort, limit, offset, { programId, owner }) {
    assert(
      tables.has(table) && sort === "id" && limit === 0 && offset === 0,
      "Unsupported consumer query.",
    );
    const field = table === "paideuo_programs" ? "id" : "program";
    assert(filter === field + " = {:programId} && owner = {:owner}", "Unsupported consumer scope.");
    return db
      .prepare("SELECT * FROM " + table + " WHERE " + field + "=? AND owner=? ORDER BY id")
      .all(programId, owner)
      .map((r) => ({
        id: r.id,
        getString: (k) => String(r[k] ?? ""),
        getInt: (k) => Number(r[k] ?? 0),
      }));
  },
});

export const readBackend = (db, programId, owner) => {
  const prior = [globalThis.$security, globalThis.ApiError, globalThis.NotFoundError];
  try {
    globalThis.$security = { sha256: digest };
    globalThis.ApiError = class extends Error {
      constructor(status, message) {
        super(message);
        this.status = status;
      }
    };
    globalThis.NotFoundError = class extends Error {};
    return consumer.inventory(adapter(db), programId, owner);
  } finally {
    [globalThis.$security, globalThis.ApiError, globalThis.NotFoundError] = prior;
  }
};

// Compare consumer data against the original dated source, not solely
// against the candidate's own output. Only planned non-rest sessions belong
// in the published review; history and standalone sessions cannot leak in.
export const compareRuntimeProjection = ({ programId, timezone, sourceRows, envelope }) => {
  assert(
    envelope.programId === programId &&
      envelope.executionEnabled === false &&
      envelope.completionEnabled === false &&
      envelope.offlineSyncAuthority === "unverified",
    "Invalid consumer authority.",
  );
  const projected = inspectV2PublishedPlan(envelope, programId);
  const expected = new Map();
  let excluded = 0;
  for (const row of sourceRows) {
    const snapshot = JSON.parse(row.prescription_snapshot);
    if (row.deleted === 1 || row.status !== "planned" || snapshot.sessionType === "rest") {
      excluded++;
      continue;
    }
    assert(!expected.has(row.id), "Duplicate legacy planned identity.");
    expected.set(row.id, { row, snapshot });
  }
  assert(
    projected.length === expected.size && envelope.items.length === expected.size,
    "Runtime publication count mismatch.",
  );
  const rawById = new Map(envelope.items.map((r) => [r.executionId, r]));
  let unknownActivityCount = 0,
    componentCount = 0;
  for (const item of projected) {
    const source = expected.get(item.executionId),
      raw = rawById.get(item.executionId);
    assert(
      source &&
        raw &&
        item.plannedLocalDate === source.row.scheduled_date &&
        item.timezone === timezone &&
        item.members.length === 1 &&
        raw.members.length === 1 &&
        item.snapshotHash === hash(raw),
      "Runtime execution identity mismatch.",
    );
    const member = item.members[0],
      original = raw.members[0];
    assert(
      equal(member.prescriptionSnapshot, source.snapshot) &&
        equal(original.prescriptionSnapshot, source.snapshot) &&
        member.title ===
          (typeof source.snapshot.title === "string" && source.snapshot.title.trim()
            ? source.snapshot.title
            : original.sourceRuleKey),
      "Runtime prescription semantics mismatch.",
    );
    for (const key of [
      "contributionIdentity",
      "componentKey",
      "trackKey",
      "sourceRuleKey",
      "recurrenceOrdinal",
      "prescriptionVersion",
      "order",
      "required",
    ])
      assert(member[key] === original[key], "Runtime member identity mismatch.");
    if (!trainingTypes.has(source.snapshot.sessionType) || member.activity !== "workout")
      unknownActivityCount++;
    assert(Array.isArray(source.snapshot.components), "Invalid dated component inventory.");
    componentCount += source.snapshot.components.length;
  }
  return {
    publishedExecutionCount: projected.length,
    excludedLegacyIdentityCount: excluded,
    projectedComponentCount: componentCount,
    unknownActivityCount,
    backendEnvelopeHash: hash(envelope),
    webProjectionHash: hash(projected),
  };
};

export const inspectRuntimeConsumerParity = (
  opts,
  reviewedSemanticHash,
  { onStage = () => {} } = {},
) => {
  assert(sha(reviewedSemanticHash), "Reviewed semantic parity hash required.");
  onStage("fingerprint");
  const before = [fingerprint(opts.sourcePath), fingerprint(opts.candidatePath)];
  onStage("semantic_audit");
  const semantic = inspectCandidateSemanticParity(opts);
  assert(
    semantic.candidateSemanticParityVerified &&
      semantic.blockers.length === 0 &&
      semantic.semanticParityHash === reviewedSemanticHash,
    "Reviewed semantic parity mismatch.",
  );
  onStage("runtime_read");
  const source = new DatabaseSync(opts.sourcePath, { readOnly: true });
  let candidate;
  let projection;
  try {
    candidate = new DatabaseSync(opts.candidatePath, { readOnly: true });
    const program = source
      .prepare("SELECT owner FROM paideuo_programs WHERE id=?")
      .get(opts.programId);
    const schedules = source
      .prepare("SELECT id,timezone FROM paideuo_program_schedules WHERE program=?")
      .all(opts.programId);
    assert(program && schedules.length === 1, "Missing scoped legacy schedule.");
    const schedule = schedules[0];
    const sourceRows = source
      .prepare("SELECT * FROM paideuo_scheduled_sessions WHERE schedule=? ORDER BY id")
      .all(schedule.id);
    const envelope = readBackend(candidate, opts.programId, program.owner);
    onStage("web_projection");
    projection = compareRuntimeProjection({
      programId: opts.programId,
      timezone: schedule.timezone,
      sourceRows,
      envelope,
    });
    assert(
      projection.publishedExecutionCount === semantic.publishedExecutionCount &&
        projection.excludedLegacyIdentityCount === semantic.legacyHistoryCount,
      "Runtime dated partition mismatch.",
    );
  } finally {
    candidate?.close();
    source.close();
  }
  onStage("final_fingerprint");
  assert(
    equal(before, [fingerprint(opts.sourcePath), fingerprint(opts.candidatePath)]),
    "Runtime audit inputs changed.",
  );
  const blockers = projection.unknownActivityCount ? ["unclassified_legacy_activity"] : [];
  const body = {
    schemaVersion: 1,
    kind: "pmv2_disposable_candidate_runtime_parity",
    programId: opts.programId,
    reviewedSemanticParityHash: reviewedSemanticHash,
    migrationPublicationHash: semantic.migrationPublicationHash,
    ...projection,
    backendReadModelVerified: true,
    webReadModelVerified: blockers.length === 0,
    candidateRuntimeReadModelParityVerified: blockers.length === 0,
    blockers,
    remainingGates: [
      "android_runtime_consumer_not_verified",
      "arbitrary_json_and_cue_semantics_not_verified",
      "android_offline_evidence_not_verified",
      "cutover_and_rollback_not_rehearsed",
    ],
    importable: false,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    parityVerified: false,
    productionCutoverAllowed: false,
  };
  return { ...body, runtimeParityHash: hash(body) };
};

export const parseArgs = (args) => {
  const semantic = [],
    values = [];
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === "--semantic-hash") values.push(args[i + 1]);
    else semantic.push(args[i], args[i + 1]);
  }
  assert(
    values.length === 1 && sha(values[0]),
    "Exactly one reviewed semantic parity hash required.",
  );
  return { ...semanticArgs(semantic), "--semantic-hash": values[0] };
};
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let stage = "arguments";
  try {
    const o = parseArgs(process.argv.slice(2));
    stage = "shadow_file";
    const result = inspectRuntimeConsumerParity(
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
      o["--semantic-hash"],
      {
        onStage: (value) => {
          stage = value;
        },
      },
    );
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (!result.candidateRuntimeReadModelParityVerified) process.exitCode = 2;
  } catch {
    process.stderr.write(
      "Candidate runtime parity audit failed at " + stage + ". Private details suppressed.\n",
    );
    process.exitCode = 1;
  }
}
