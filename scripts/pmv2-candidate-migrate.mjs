import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import { inspectShadow } from "./pmv2-shadow.mjs";
import { buildIdentityLedger, verifyIdentityLedger } from "./pmv2-shadow-reconcile.mjs";
import { buildAuthoringShadow } from "./pmv2-shadow-authoring.mjs";
import { inspectEvidenceParity } from "./pmv2-evidence-parity.mjs";
import { buildLegacyIdentityClaims } from "./pmv2-legacy-identity-claims.mjs";
import { buildPublicationReconciliation } from "./pmv2-publication-plan.mjs";
import preparation from "../services/backend/pb_hooks/program-model-v2-legacy-publication-preparation.cjs";
import materialization from "../services/backend/pb_hooks/program-model-v2-legacy-execution-materialization.cjs";
import { readHistoryEvidence } from "./pmv2-legacy-history.mjs";
import history from "../services/backend/pb_hooks/program-model-v2-legacy-history.cjs";
import publication from "../services/backend/pb_hooks/program-model-v2-legacy-publication-seal.cjs";

const { serialize } = domain;
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const eq = (a, b) => serialize(a) === serialize(b);
const hash = (x) => createHash("sha256").update(serialize(x)).digest("hex");
const root = resolve(import.meta.dirname, "..");
const archive = "legacy_occurrence_evidence";
const identityClaims = "legacy_execution_identities";
const disabled = {
  importable: false,
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
  parityVerified: false,
  productionCutoverAllowed: false,
};

export const buildCandidatePayload = (fresh, verified) => {
  const authoring = buildAuthoringShadow(fresh);
  assert(!fresh.conflicts.length && !authoring.conflicts.length, "Unresolved source conflicts.");
  const sources = new Map(fresh.source.sessions.map((s) => [s.id, s]));
  const current = new Map(authoring.sourceMappings.map((m) => [m.sourceId, m]));
  const relations = new Map(authoring.relations.map((r) => [r.executionId, r]));
  const occurrences = fresh.mappings.sessions.map((mapping) => ({
    mapping,
    source: sources.get(mapping.sourceId),
    relation: relations.get(mapping.sourceId),
    current: current.get(mapping.sourcePrescriptionId) ?? null,
  }));
  assert(
    occurrences.every((x) => x.source && x.relation),
    "Incomplete archive evidence.",
  );
  return {
    programId: fresh.programId,
    owner: fresh.source.program[0].row.owner,
    model: authoring.model,
    ledgerHash: verified.ledgerHash,
    occurrences,
  };
};

const stopped = (path) => {
  const s = lstatSync(path);
  assert(
    s.isFile() && !s.isSymbolicLink() && s.nlink === 1,
    "Database must be an independent regular file.",
  );
  for (const suffix of ["-wal", "-journal", "-shm"])
    assert(
      !existsSync(path + suffix),
      "Stop PocketBase and use a standalone SQLite backup without sidecars.",
    );
};
const inside = (parent, path) => {
  const r = relative(parent, path);
  return r === "" || (!r.startsWith(".." + sep) && r !== ".." && !isAbsolute(r));
};
const requireNewOutput = (output, storageRoots) => {
  const p = join(realpathSync(dirname(resolve(output))), basename(resolve(output)));
  for (const storage of storageRoots)
    assert(!inside(realpathSync(storage), p), "Output cannot be inside an input storage tree.");
  assert(!existsSync(p), "Output directory must not exist.");
  return p;
};

// Reopen actual PocketBase rows. Resolve physical parent/scope IDs to logical
// keys before comparing every persisted graph field and dated evidence payload.
export const verifyCandidateDraft = (path, p) => {
  assert(
    p.materializationPreparationHash == null || p.publicationPlan,
    "Materialization requires a verified publication plan.",
  );
  assert(
    p.publicationMaterializationHash == null || p.materializationPreparationHash != null,
    "Publication requires verified materialization.",
  );
  assert(
    p.historyPublicationHash == null || p.publicationMaterializationHash != null,
    "History requires sealed publication.",
  );
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const read = (kind) =>
      db
        .prepare("SELECT * FROM paideuo_v2_" + kind + " WHERE program=? ORDER BY id")
        .all(p.programId);
    const scoped = (kind) => {
      const records = read(kind);
      assert(
        records.every((r) => r.owner === p.owner),
        "Wrong V2 owner.",
      );
      return records;
    };
    const json = (r, k) => JSON.parse(r[k]);
    const compare = (actual, expected, key) => {
      const sort = (items) =>
        [...items].sort((a, b) => String(key(a)).localeCompare(String(key(b))));
      assert(eq(sort(actual), sort(expected)), "Persisted V2 graph content mismatch.");
    };
    const m = p.model,
      cycles = scoped("cycles"),
      instances = scoped("cycle_instances");
    const ck = new Map(cycles.map((r) => [r.id, r.key])),
      ik = new Map(instances.map((r) => [r.id, r.instance_key]));
    const linked = (keys, id) => {
      if (!id) return "";
      assert(keys.has(id), "Cross-program or missing V2 relation.");
      return keys.get(id);
    };
    compare(
      cycles.map((r) => ({
        key: r.key,
        kind: r.kind,
        position: r.position,
        durationDays: r.duration_days,
        startOffsetDays: r.start_offset_days,
        boundaryPolicy: r.boundary_policy,
        boundaryOptions: json(r, "boundary_options"),
        objectives: json(r, "objectives"),
        policy: json(r, "policy_overrides"),
        parent: linked(ck, r.parent),
        revision: r.revision,
      })),
      m.cycles.map((c) => ({
        key: c.key,
        kind: c.kind,
        position: c.position ?? 1,
        durationDays: c.durationDays,
        startOffsetDays: c.startOffsetDays ?? 0,
        boundaryPolicy: c.boundaryPolicy ?? "fixed",
        boundaryOptions: c.boundaryOptions ?? {},
        objectives: c.objectives ?? [],
        policy: c.schedulingPolicy == null ? {} : { schedulingPolicy: c.schedulingPolicy },
        parent: c.parentKey ?? "",
        revision: c.revision ?? 1,
      })),
      (r) => r.key,
    );
    compare(
      instances.map((r) => ({
        key: r.instance_key,
        cycle: linked(ck, r.definition),
        ordinal: r.ordinal,
        start: r.start_relative_day,
        end: r.end_relative_day_exclusive,
        parent: linked(ik, r.parent_instance),
        revision: r.definition_revision,
      })),
      m.instances.map((i) => ({
        key: i.key,
        cycle: i.cycleKey,
        ordinal: i.ordinal,
        start: i.startRelativeDay,
        end: i.endRelativeDayExclusive,
        parent: i.parentKey ?? "",
        revision: i.definitionRevision ?? 1,
      })),
      (r) => r.key,
    );
    compare(
      scoped("relative_days").map((r) => ({
        cycle: linked(ck, r.cycle),
        day: r.day_index,
        kind: r.day_kind,
        rest: Boolean(r.protected_rest),
        recovery: json(r, "recovery_assignment"),
        prescriptions: json(r, "prescriptions"),
      })),
      m.relativeDays.map((d) => ({
        cycle: d.cycleKey,
        day: d.dayIndex,
        kind: d.kind,
        rest: d.protectedRest ?? false,
        recovery: d.recoveryAssignment ?? null,
        prescriptions: d.prescriptions ?? [],
      })),
      (r) => r.cycle + ":" + r.day,
    );
    compare(
      scoped("tracks").map((r) => ({
        key: r.track_key,
        name: r.name,
        scope: linked(ck, r.scope_cycle),
        basis: r.temporal_basis,
        range: r.range_mode,
        start: r.start_local_date,
        end: r.end_local_date,
        priority: r.priority,
        recurrence: json(r, "recurrence"),
        rules: json(r, "prescription_rules"),
        policy: json(r, "policy_overrides"),
        composition: json(r, "composition_rule"),
        exceptions: json(r, "exceptions"),
        revision: r.revision,
      })),
      m.tracks.map((t) => ({
        key: t.key,
        name: t.name ?? t.key,
        scope: t.scopeCycleKey ?? "",
        basis: t.temporalBasis,
        range: t.range?.mode ?? "inherit",
        start: t.range?.startLocalDate ?? "",
        end: t.range?.endLocalDate ?? "",
        priority: t.priority ?? 0,
        recurrence: t.recurrence,
        rules: t.prescriptionRules ?? [],
        policy: {
          ...(t.schedulingPolicy == null ? {} : { schedulingPolicy: t.schedulingPolicy }),
          ...(t.constraints == null ? {} : { constraints: t.constraints }),
        },
        composition: t.compositionRule ?? {},
        exceptions: t.exceptions ?? [],
        revision: t.revision ?? 1,
      })),
      (r) => r.key,
    );
    const operationId = "pmv2-rehearsal-" + p.ledgerHash;
    const receipts = scoped("revisions");
    const initial = receipts.find((r) => r.operation_id === operationId);
    assert(
      receipts.length ===
        (p.publicationMaterializationHash != null
          ? 4
          : p.materializationPreparationHash != null
            ? 3
            : p.publicationPlan
              ? 2
              : 1) &&
        initial?.kind === "structure_edit" &&
        initial.request_hash === hash({ model: m, operationId }) &&
        eq(json(initial, "after_state").sourceModel, m),
      "Draft receipt mismatch.",
    );
    const occurrences = scoped(archive);
    compare(
      occurrences.map((r) => ({
        id: r.legacy_session_id,
        ledger: r.ledger_hash,
        payload: json(r, "payload"),
      })),
      p.occurrences.map((o) => ({ id: o.mapping.sourceId, ledger: p.ledgerHash, payload: o })),
      (r) => r.id,
    );
    const claims = scoped(identityClaims);
    const expectedClaims = p.identityClaims ?? [];
    const archiveById = new Map(occurrences.map((r) => [r.id, r.legacy_session_id]));
    compare(
      claims.map((r) => {
        assert(
          r.id === r.legacy_session &&
            archiveById.get(r.archive) === r.id &&
            r.ledger_hash === p.ledgerHash,
          "Legacy identity claim relation mismatch.",
        );
        const body = json(r, "payload");
        assert(
          body.id === r.id &&
            r.disposition === body.disposition &&
            r.source_hash === body.sourceHash,
          "Legacy identity claim state mismatch.",
        );
        return body;
      }),
      expectedClaims,
      (r) => r.id,
    );
    if (p.identityClaims)
      assert(
        eq(buildLegacyIdentityClaims(path, p), expectedClaims),
        "Persisted legacy evidence links changed.",
      );
    let publicationReadback = {};
    const anchors = scoped("schedule_anchors"),
      bindings = scoped("composition_bindings");
    if (p.publicationPlan) {
      const schedule = db
        .prepare("SELECT start_date,timezone FROM paideuo_program_schedules WHERE program=?")
        .all(p.programId);
      const program = db
        .prepare("SELECT status FROM paideuo_programs WHERE id=? AND owner=?")
        .get(p.programId, p.owner);
      assert(schedule.length === 1 && program, "Missing verified source schedule.");
      const expected = preparation.preparationRecords(p, schedule[0], program.status, hash);
      const pick = (record, fields, jsonFields = []) =>
        Object.fromEntries(
          Object.keys(fields).map((k) => [k, jsonFields.includes(k) ? json(record, k) : record[k]]),
        );
      assert(
        anchors.length === 1 && eq(pick(anchors[0], expected.anchor), expected.anchor),
        "Schedule anchor readback mismatch.",
      );
      assert(
        bindings.length === 1 &&
          eq(pick(bindings[0], expected.bindings, ["bindings"]), expected.bindings),
        "Composition bindings readback mismatch.",
      );
      const receipt = receipts.find((r) => r.operation_id === expected.receipt.operation_id);
      assert(
        receipt &&
          eq(
            pick(receipt, expected.receipt, ["before_state", "after_state", "affected_ids"]),
            expected.receipt,
          ),
        "Migration composition receipt readback mismatch.",
      );
      publicationReadback = { ...expected.report, publicationPreparationReadbackVerified: true };
      if (p.materializationPreparationHash != null) {
        const records = materialization.materializationRecords(
          p,
          schedule[0],
          program.status,
          hash,
        );
        const compareRecords = (kind, expectedRows, jsonFields = []) => {
          const actual = scoped(kind);
          const fields = expectedRows[0];
          assert(
            actual.length === expectedRows.length &&
              eq(
                actual
                  .map((r) => pick(r, fields, jsonFields))
                  .sort((a, b) => a.id.localeCompare(b.id)),
                expectedRows,
              ),
            "Materialized " + kind + " readback mismatch.",
          );
        };
        compareRecords("execution_staging", records.stages, ["member_snapshots"]);
        compareRecords("execution_reservations", records.reservations);
        const materializedReceipt = receipts.find(
          (r) => r.operation_id === records.receipt.operation_id,
        );
        assert(
          materializedReceipt &&
            eq(
              pick(materializedReceipt, records.receipt, [
                "before_state",
                "after_state",
                "affected_ids",
              ]),
              records.receipt,
            ),
          "Migration materialization receipt readback mismatch.",
        );
        publicationReadback = {
          ...publicationReadback,
          ...records.report,
          executionIdentityMaterializationReadbackVerified: true,
        };
        if (p.publicationMaterializationHash != null) {
          const sealed = publication.publicationRecords(p, schedule[0], program.status, hash);
          compareRecords("published_executions", sealed.publications, ["snapshot"]);
          const receipt = receipts.find((r) => r.operation_id === sealed.receipt.operation_id);
          assert(
            receipt &&
              eq(
                pick(receipt, sealed.receipt, ["before_state", "after_state", "affected_ids"]),
                sealed.receipt,
              ),
            "Migration publication receipt readback mismatch.",
          );
          publicationReadback = {
            ...publicationReadback,
            ...sealed.report,
            migrationPublicationReadbackVerified: true,
          };
          if (p.historyPublicationHash != null) {
            assert(
              eq(readHistoryEvidence(path, p), p.historyEvidence),
              "Historical source evidence hash mismatch.",
            );
            const integrated = history.historyRecords(p, sealed, hash);
            compareRecords("legacy_history", integrated.records, ["payload"]);
            publicationReadback = {
              ...publicationReadback,
              ...integrated.report,
              legacyHistoryReadbackVerified: true,
            };
          }
        }
      }
    } else
      assert(
        !anchors.length && !bindings.length,
        "Unexpected anchor or composition binding state.",
      );
    if (p.materializationPreparationHash == null)
      for (const kind of ["execution_staging", "execution_reservations"])
        assert(scoped(kind).length === 0, "Unexpected execution identity state.");
    if (p.publicationMaterializationHash == null)
      assert(scoped("published_executions").length === 0, "Unexpected published execution state.");
    if (p.historyPublicationHash == null)
      assert(scoped("legacy_history").length === 0, "Unexpected legacy history state.");
    for (const kind of ["contributions", "compositions", "availability", "execution_results"])
      assert(scoped(kind).length === 0, "Unexpected executable or anchor state.");
    return {
      ...publicationReadback,
      currentAuthoringReadbackVerified: true,
      datedEvidenceReadbackVerified: true,
      legacyOccurrenceCount: occurrences.length,
      identityClaimsPersisted: p.identityClaims != null,
      identityClaimCount: claims.length,
      identityClaimHash: p.identityClaims ? hash(expectedClaims) : null,
      legacyEvidenceLinkCount: expectedClaims.reduce((total, c) => total + c.links.length, 0),
      legacyEvidenceLinkReadbackVerified: p.identityClaims != null,
      cycles: cycles.length,
      instances: instances.length,
      relativeDays: m.relativeDays.length,
      tracks: m.tracks.length,
    };
  } finally {
    db.close();
  }
};

export const generatedMigration = (payload, helperPath) =>
  "migrate((app)=>{require(" +
  JSON.stringify(helperPath.replaceAll("\\", "/")) +
  ").applyDisposableDraft(app,JSON.parse(" +
  JSON.stringify(JSON.stringify(payload)) +
  "));},()=>{throw Error('Discard the disposable rehearsal copy instead.');});\n";

// PocketBase logs may contain training or account data. Never interpolate them
// into stderr or expose arbitrary OS error messages.
const migrationTimeoutMs = 180000;
const migrationBufferBytes = 16 * 1024 * 1024;
export const describeMigrationFailure = (run, phase) => {
  const knownPhase = phase === "schema" ? "schema" : "draft";
  const code = run.error?.code;
  const reason =
    code === "ENOENT"
      ? "executable_not_found"
      : code === "EACCES" || code === "EPERM"
        ? "executable_access_denied"
        : code === "ETIMEDOUT"
          ? "timeout"
          : code === "ENOBUFS"
            ? "output_buffer_exceeded"
            : run.error
              ? "spawn_error"
              : run.signal
                ? "terminated"
                : "migration_exit";
  const status = Number.isInteger(run.status) ? run.status : null;
  const signal = ["SIGTERM", "SIGKILL", "SIGINT", "SIGABRT", "SIGSEGV"].includes(run.signal)
    ? run.signal
    : null;
  return { phase: knownPhase, reason, exitStatus: status, signal };
};
const runMigration = (output, migrations, hooks, phase, privateLog) => {
  const run = spawnSync(
    "pocketbase",
    [
      "migrate",
      "up",
      "--dir=" + output,
      "--migrationsDir=" + migrations,
      "--hooksDir=" + hooks,
      "--automigrate=false",
    ],
    {
      cwd: root,
      timeout: migrationTimeoutMs,
      maxBuffer: migrationBufferBytes,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (!run.error && run.status === 0 && !run.signal) return;
  throw migrationFailure(run, phase, output, privateLog);
};
export const migrationFailure = (run, phase, output, privateLog = false) => {
  const diagnostic = describeMigrationFailure(run, phase);
  let logStatus = "";
  if (privateLog) {
    try {
      writeFileSync(
        join(output, "pocketbase-failure.private.log"),
        "STDOUT:\n" + (run.stdout ?? "") + "\nSTDERR:\n" + (run.stderr ?? ""),
        { mode: 0o600, flag: "wx" },
      );
      logStatus =
        " Private log saved in failed output; inspect locally only, never share or commit it.";
    } catch {
      logStatus = " Private log could not be saved.";
    }
  }
  return Error(
    "PocketBase rehearsal migration failed; discard output. " +
      JSON.stringify(diagnostic) +
      " (raw private logs suppressed)." +
      logStatus,
  );
};

// The production schema is synchronized through PocketBase's collection import,
// not necessarily through the repository migration journal. Match dev-backend's
// restored-schema detection, but run only this reviewed V2 migration set in that
// case. Never fabricate legacy migration records or replay historical V1 DDL.
export const restoredV2Migrations = Object.freeze([
  "1760000056_program_model_v2.js",
  "1760000057_v2_cycle_policy_overrides.js",
  "1760000058_v2_authoritative_schedule_anchor.js",
  "1760000059_v2_availability.js",
  "1760000060_v2_composition_bindings.js",
  "1760000061_v2_execution_staging.js",
  "1760000062_v2_stage_revision_kind.js",
  "1760000063_v2_execution_reservations.js",
  "1760000064_v2_published_execution_snapshots.js",
  "1760000065_v2_execution_results.js",
  "1760000066_v2_device_sync_reports.js",
  "1760000067_v2_device_registry.js",
  "1760000068_v2_device_lifecycle.js",
  "1760000069_v2_device_credentials.js",
  "1760000070_v2_device_roster_assertions.js",
  "1760000071_v2_legacy_occurrence_evidence.js",
  "1760000072_v2_legacy_execution_identities.js",
  "1760000073_v2_legacy_history.js",
  "1760000074_v2_cutover_authority.js",
]);
export const schemaMigrationPlan = (path, available) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const prefixed = db.prepare("SELECT 1 FROM _collections WHERE name='paideuo_users'").get();
    const appliedPrefix = db
      .prepare("SELECT 1 FROM _migrations WHERE file='1760000001_prefix_collections.js'")
      .get();
    if (!prefixed || appliedPrefix)
      return {
        mode: "repository_history",
        // Do not run the production data conversion before the original
        // cutover has imported and activated its source authority.
        files: available
          .filter((file) => file !== "1760000102_gpp_native_record_conversion.js")
          .sort(),
      };
    assert(
      restoredV2Migrations.every((file) => available.includes(file)),
      "Reviewed V2 schema migration set is incomplete.",
    );
    return { mode: "restored_schema_v2_only", files: [...restoredV2Migrations] };
  } finally {
    db.close();
  }
};

// Check the complete DB-wide additive inventory, not only program-scoped readback.
export const assertCandidateAdditions = (retained, readback) => {
  const expectedAdds = {
    cycles: readback.cycles,
    cycle_instances: readback.instances,
    relative_days: readback.relativeDays,
    tracks: readback.tracks,
    revisions: readback.migrationPublicationReadbackVerified
      ? 4
      : readback.executionIdentityMaterializationReadbackVerified
        ? 3
        : readback.publicationPreparationReadbackVerified
          ? 2
          : 1,
    published_executions: readback.publishedExecutionCount ?? 0,
    legacy_history: readback.legacyHistoryCount ?? 0,
    execution_staging: readback.materializedStagingCount ?? 0,
    execution_reservations: readback.materializedExecutionIdentityCount ?? 0,
    schedule_anchors: readback.scheduleAnchorPersisted ? 1 : 0,
    composition_bindings: readback.compositionBindingsPersisted ? 1 : 0,
    [archive]: readback.legacyOccurrenceCount,
    [identityClaims]: readback.identityClaimCount,
  };
  for (const row of retained.tables) {
    if (row.table.startsWith("paideuo_v2_"))
      assert(
        row.addedV2Count === (expectedAdds[row.table.slice("paideuo_v2_".length)] ?? 0),
        "Unexpected V2 additions.",
      );
  }
};

export const rehearseCandidate = (opts) => {
  const {
    sourcePath,
    candidatePath,
    programId,
    shadow,
    ledgerPath,
    sourceStorage,
    candidateStorage,
  } = opts;
  assert(sourceStorage && candidateStorage, "Both independent storage copies are mandatory.");
  stopped(sourcePath);
  stopped(candidatePath);
  const output = requireNewOutput(opts.outputDir, [sourceStorage, candidateStorage]);
  const baseline = inspectEvidenceParity(opts);
  assert(
    baseline.retentionEvidenceVerified,
    "Input evidence retention is blocked: " + baseline.blockers.join(", "),
  );
  const fresh = inspectShadow(sourcePath, programId);
  const verified = verifyIdentityLedger(ledgerPath, buildIdentityLedger(fresh, shadow));
  const payload = buildCandidatePayload(fresh, verified);
  if (opts.adoptIdentities) payload.identityClaims = buildLegacyIdentityClaims(sourcePath, payload);
  if (opts.preparePublication != null) {
    assert(opts.adoptIdentities, "Publication preparation requires --adopt-identities.");
    payload.publicationPlan = buildPublicationReconciliation(fresh, payload);
    payload.publicationPlanHash = opts.preparePublication;
    // Fail before copying any database if the reviewed plan is stale or unresolved.
    preparation.preparationRecords(
      payload,
      fresh.source.schedule[0].row,
      fresh.source.program[0].row.status,
      hash,
    );
  }
  if (opts.materializeExecutions != null) {
    assert(
      opts.adoptIdentities && opts.preparePublication != null,
      "Execution materialization requires --adopt-identities and --prepare-publication.",
    );
    payload.materializationPreparationHash = opts.materializeExecutions;
    materialization.materializationRecords(
      payload,
      fresh.source.schedule[0].row,
      fresh.source.program[0].row.status,
      hash,
    );
  }
  if (opts.sealPublication != null) {
    assert(
      opts.adoptIdentities && opts.preparePublication != null && opts.materializeExecutions != null,
      "Publication sealing requires --adopt-identities, --prepare-publication and --materialize-executions.",
    );
    payload.publicationMaterializationHash = opts.sealPublication;
    publication.publicationRecords(
      payload,
      fresh.source.schedule[0].row,
      fresh.source.program[0].row.status,
      hash,
    );
  }
  if (opts.integrateHistory != null) {
    assert(opts.sealPublication != null, "History requires --seal-publication.");
    payload.historyPublicationHash = opts.integrateHistory;
    const sealed = publication.publicationRecords(
      payload,
      fresh.source.schedule[0].row,
      fresh.source.program[0].row.status,
      hash,
    );
    assert(
      sealed.report.migrationPublicationHash === opts.integrateHistory,
      "Migration publication hash mismatch.",
    );
    payload.historyEvidence = readHistoryEvidence(sourcePath, payload);
    history.historyRecords(payload, sealed, hash);
  }
  // Exclusive destination, never mutate or serve either input. Deliberately
  // retain failed output for diagnosis; it must not be reused as a candidate.
  mkdirSync(output, { mode: 0o700 });
  const outputDb = join(output, "data.db"),
    outputStorage = join(output, "storage");
  copyFileSync(candidatePath, outputDb);
  chmodSync(outputDb, 0o600);
  cpSync(candidateStorage, outputStorage, { recursive: true, errorOnExist: true, force: false });
  assert(
    inspectEvidenceParity({ ...opts, candidatePath: outputDb, candidateStorage: outputStorage })
      .retentionEvidenceVerified,
    "Output copy failed baseline checks.",
  );
  const temp = mkdtempSync(join(tmpdir(), "pmv2-private-migration-"));
  try {
    const migrations = join(temp, "migrations"),
      hooks = join(temp, "hooks");
    const schemaSource = join(root, "services/backend/pb_migrations");
    const schemaPlan = schemaMigrationPlan(
      outputDb,
      readdirSync(schemaSource).filter((file) => file.endsWith(".js")),
    );
    mkdirSync(migrations);
    for (const file of schemaPlan.files)
      copyFileSync(join(schemaSource, file), join(migrations, file));
    mkdirSync(hooks);
    // No router or scheduled hooks are loaded during this offline conversion.
    const hookSource = join(root, "services/backend/pb_hooks");
    for (const file of readdirSync(hookSource).filter(
      (f) => f.endsWith(".cjs") && !f.endsWith(".test.cjs"),
    ))
      copyFileSync(join(hookSource, file), join(hooks, file));
    runMigration(output, migrations, hooks, "schema", opts.privateLog);
    const generated = join(migrations, "9999999999_pmv2_disposable_rehearsal.js");
    writeFileSync(
      generated,
      generatedMigration(payload, join(hooks, "program-model-v2-disposable-import.cjs")),
      { mode: 0o600, flag: "wx" },
    );
    runMigration(output, migrations, hooks, "draft", opts.privateLog);
    const readback = verifyCandidateDraft(outputDb, payload);
    const retained = inspectEvidenceParity({
      ...opts,
      candidatePath: outputDb,
      candidateStorage: outputStorage,
    });
    const copiedCandidateRetained = inspectEvidenceParity({
      ...opts,
      sourcePath: candidatePath,
      sourceStorage: candidateStorage,
      candidatePath: outputDb,
      candidateStorage: outputStorage,
    });
    assert(
      retained.retentionEvidenceVerified && copiedCandidateRetained.retentionEvidenceVerified,
      "Post-conversion retention failed; discard output.",
    );
    assertCandidateAdditions(copiedCandidateRetained, readback);
    assert(
      retained.candidateProposedReservations === (readback.materializedExecutionIdentityCount ?? 0),
      "Unexpected reused legacy reservation identities.",
    );
    return {
      schemaVersion: 1,
      kind: "pmv2_disposable_candidate_rehearsal",
      programId,
      ledgerHash: verified.ledgerHash,
      schemaMigrationMode: schemaPlan.mode,
      ...readback,
      draftPersisted: true,
      retentionEvidenceVerified: true,
      retentionReportHash: retained.reportHash,
      ...disabled,
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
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
    "--output-dir",
  ];
  const o = {};
  for (let i = 0; i < args.length;) {
    const key = args[i++];
    if (key === "--private-log" || key === "--adopt-identities") {
      assert(!Object.hasOwn(o, key), "Invalid candidate migration arguments.");
      o[key] = true;
      continue;
    }
    assert(
      (keys.includes(key) ||
        key === "--prepare-publication" ||
        key === "--materialize-executions" ||
        key === "--seal-publication" ||
        key === "--integrate-history") &&
        args[i] &&
        !args[i].startsWith("--") &&
        !Object.hasOwn(o, key),
      "Invalid candidate migration arguments.",
    );
    o[key] = args[i++];
  }
  assert(
    keys.every((k) => Object.hasOwn(o, k)),
    "All candidate migration arguments are required, including both storage roots and a new output directory.",
  );
  if (Object.hasOwn(o, "--prepare-publication"))
    assert(
      o["--adopt-identities"] === true && /^[a-f0-9]{64}$/.test(o["--prepare-publication"]),
      "Publication preparation requires --adopt-identities and a reconciliation plan SHA-256.",
    );
  if (Object.hasOwn(o, "--materialize-executions"))
    assert(
      o["--adopt-identities"] === true &&
        Object.hasOwn(o, "--prepare-publication") &&
        /^[a-f0-9]{64}$/.test(o["--materialize-executions"]),
      "Execution materialization requires --adopt-identities, --prepare-publication and a preparation SHA-256.",
    );
  if (Object.hasOwn(o, "--seal-publication"))
    assert(
      o["--adopt-identities"] === true &&
        Object.hasOwn(o, "--prepare-publication") &&
        Object.hasOwn(o, "--materialize-executions") &&
        /^[a-f0-9]{64}$/.test(o["--seal-publication"]),
      "Publication sealing requires all previous options and a materialization SHA-256.",
    );
  if (Object.hasOwn(o, "--integrate-history"))
    assert(
      Object.hasOwn(o, "--seal-publication") && /^[a-f0-9]{64}$/.test(o["--integrate-history"]),
      "History requires --seal-publication and a migration publication SHA-256.",
    );
  return o;
};
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const o = parseArgs(process.argv.slice(2));
    const report = rehearseCandidate({
      sourcePath: o["--snapshot"],
      candidatePath: o["--candidate"],
      programId: o["--program"],
      shadow: JSON.parse(readFileSync(o["--shadow"], "utf8")),
      ledgerPath: o["--ledger"],
      sourceStorage: o["--source-attachments"],
      candidateStorage: o["--candidate-attachments"],
      outputDir: o["--output-dir"],
      privateLog: o["--private-log"] === true,
      adoptIdentities: o["--adopt-identities"] === true,
      preparePublication: o["--prepare-publication"],
      materializeExecutions: o["--materialize-executions"],
      sealPublication: o["--seal-publication"],
      integrateHistory: o["--integrate-history"],
    });
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    process.stderr.write(String(error.message) + "\n");
    process.exitCode = 1;
  }
}
