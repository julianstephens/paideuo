/* oxlint-disable import/no-commonjs */
// A read-only, non-importable revision audit. Never represent the initial
// sourceModel as the current graph after confirmed draft rescheduling.
const { serialize, validateModelGraph } = require(__hooks + "/program-model-v2-domain.cjs");
const { hydrateV2Graph } = require(__hooks + "/program-model-v2-hydrate.cjs");
const v2 = require(__hooks + "/program-model-v2.cjs");
const rows = (db, table, programId, owner) =>
  db.findRecordsByFilter(
    table,
    table === "paideuo_program_schedules"
      ? "program = {:programId}"
      : "program = {:programId} && owner = {:owner}",
    "id",
    0,
    0,
    { programId, owner },
  );
const hash = (x) => $security.sha256(serialize(x));
const identity = (row, tracks) => {
  const track = tracks.get(row.track);
  if (!track) throw new ApiError(409, "V2 revision references a missing track.");
  return track + ":" + row.source_rule_key + ":" + row.recurrence_ordinal;
};
const audit = (source, programId) => {
  const revisions = source.revisions;
  if (revisions.some((r) => r.after_state?.kind === "native_canonical_draft"))
    throw new ApiError(409, "Canonical structural drafts require canonical graph interchange.");
  if (
    Array.isArray(revisions) &&
    revisions.some((r) => r.operation_id.startsWith("phase-details:"))
  ) {
    const a = require("./program-model-v2-phase-plan.cjs").audit(source, programId);
    return {
      schemaVersion: 2,
      kind: "v2_program_revision_state",
      programId,
      importable: false,
      model: a.model,
      receipts: revisions
        .filter((r) => !r.operation_id.startsWith("phase-details:"))
        .map((r) => ({
          operationId: r.operation_id,
          requestHash: r.request_hash,
          kind: r.kind,
        })),
      phasePlan: a.state,
      revisionCount: revisions.length,
      stateHash: a.state.stateHash,
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
    };
  }
  if (
    Array.isArray(revisions) &&
    revisions.some((r) => r.after_state?.kind === "native_relative_days")
  ) {
    const workoutLedger = revisions.some((r) => r.after_state?.kind === "native_day_workouts");
    const trackLedger = revisions.some((r) => r.after_state?.kind === "native_cycle_tracks");
    const state = trackLedger
      ? require("./program-model-v2-track-authoring.cjs").auditTracks(source, programId)
      : workoutLedger
        ? require("./program-model-v2-workout-authoring.cjs").auditWorkouts(source, programId)
        : require("./program-model-v2-relative-day-authoring.cjs").auditDays(source, programId);
    const { receipts } = state;
    let model;
    try {
      model = hydrateV2Graph(source, programId);
      validateModelGraph(model);
    } catch {
      throw new ApiError(409, "Stored V2 model needs reconciliation.");
    }
    return {
      schemaVersion: 2,
      kind: "v2_program_revision_state",
      programId,
      importable: false,
      model,
      receipts,
      revisionCount: revisions.length,
      stateHash: hash({ programId, model, receipts }),
      relativeDaysEditable: !workoutLedger && !trackLedger,
      workoutsEditable: model.relativeDays.some(
        (d) => !d.protectedRest && ["training", "mixed"].includes(d.kind),
      ),
      tracksEditable: model.relativeDays.some(
        (d) => !d.protectedRest && ["training", "mixed"].includes(d.kind),
      ),
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
    };
  }
  if (
    Array.isArray(revisions) &&
    revisions.length === 2 &&
    revisions.every((r) => r.kind === "structure_edit")
  ) {
    const evidence = require("./program-model-v2-cycle-structure.cjs").auditStructure(
      source,
      programId,
    );
    let model;
    try {
      model = hydrateV2Graph(source, programId);
      validateModelGraph(model);
    } catch {
      throw new ApiError(409, "Stored V2 model needs reconciliation.");
    }
    const receipts = [evidence];
    return {
      schemaVersion: 2,
      kind: "v2_program_revision_state",
      programId,
      importable: false,
      model,
      receipts,
      revisionCount: 2,
      ...(require("./program-model-v2-relative-day-authoring.cjs").eligible(source) &&
      !source.relative_days.length
        ? { relativeDaysEditable: true }
        : {}),
      stateHash: hash({ programId, model, receipts }),
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
    };
  }
  if (
    !Array.isArray(revisions) ||
    revisions.length === 0 ||
    revisions[0].kind !== "structure_edit" ||
    revisions.some((r, i) => i > 0 && r.kind !== "reschedule")
  )
    throw new ApiError(409, "Unsupported V2 revision history requires reconciliation.");
  const tracks = new Map(source.tracks.map((t) => [t.id, t.track_key]));
  const contributions = new Map();
  for (const row of source.contributions) {
    if (row.state !== "draft")
      throw new ApiError(409, "Non-draft V2 contribution cannot be exported.");
    const key = identity(row, tracks);
    if (contributions.has(key)) throw new ApiError(409, "Duplicate V2 contribution identity.");
    contributions.set(key, row);
  }
  const amended = new Map();
  const receiptEvidence = [];
  for (const revision of revisions.slice(1)) {
    const before = revision.before_state;
    const after = revision.after_state;
    if (
      !before ||
      !after ||
      !Array.isArray(after.changes) ||
      after.changes.length !== 1 ||
      !after.after ||
      !revision.operation_id ||
      !revision.request_hash
    )
      throw new ApiError(409, "Incomplete V2 revision receipt.");
    const [change] = after.changes;
    const key = change.identity;
    const row = contributions.get(key);
    if (
      !row ||
      row.id !== before.recordId ||
      row.id !== after.after.recordId ||
      before.identity !== key ||
      after.after.identity !== key ||
      before.state !== "draft" ||
      after.after.state !== "draft" ||
      typeof before.plannedLocalDate !== "string" ||
      typeof after.after.plannedLocalDate !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(after.after.plannedLocalDate) ||
      change.before?.plannedLocalDate !== before.plannedLocalDate ||
      change.after?.plannedLocalDate !== after.after.plannedLocalDate ||
      (amended.has(key) && amended.get(key) !== before.plannedLocalDate)
    )
      throw new ApiError(409, "V2 revision ledger diverges from persisted contributions.");
    amended.set(key, after.after.plannedLocalDate);
    receiptEvidence.push({
      operationId: revision.operation_id,
      requestHash: revision.request_hash,
      kind: revision.kind,
      contributionIdentity: key,
      beforeLocalDate: before.plannedLocalDate,
      afterLocalDate: after.after.plannedLocalDate,
      undoOf: after.undoOf ?? null,
    });
  }
  for (const [key, date] of amended) {
    if (contributions.get(key).planned_local_date !== date)
      throw new ApiError(409, "V2 contribution date diverges from revision ledger.");
  }
  // The hydrated graph is tied to the source program. persistedId preserves
  // evidence identity and intentionally prevents using this as an import doc.
  let model;
  try {
    model = hydrateV2Graph(source, programId);
    validateModelGraph(model);
  } catch (error) {
    throw new ApiError(409, "Stored V2 model needs reconciliation: " + error.message);
  }
  return {
    schemaVersion: 2,
    kind: "v2_program_revision_state",
    programId,
    importable: false,
    model,
    receipts: receiptEvidence,
    ...(revisions[0]?.after_state?.nativeCreationHash &&
    require("./program-model-v2-cycle-structure.cjs").eligible(source)
      ? { hierarchyEditable: true, relativeDaysEditable: true }
      : {}),
    revisionCount: revisions.length,
    // Bind both receipts and current graph to a single tamper-evident read.
    stateHash: hash({ programId, model, receipts: receiptEvidence }),
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
  };
};
const draftSource = (db, programId, owner) => {
  if (
    !db.findRecordsByFilter(
      "paideuo_programs",
      "id = {:programId} && owner = {:owner}",
      "id",
      0,
      0,
      { programId, owner },
    ).length
  )
    throw new NotFoundError("Program not found.");
  // Reject a partially or fully published program. Revision audits are
  // explicitly draft-only and must not omit execution or reservation evidence.
  for (const table of [
    "paideuo_program_schedules",
    "paideuo_v2_execution_staging",
    "paideuo_v2_execution_reservations",
    "paideuo_v2_published_executions",
  ]) {
    if (rows(db, table, programId, owner).length)
      throw new ApiError(409, "Published or staged V2 evidence cannot be omitted from export.");
  }
  const source = v2.snapshot(db, programId, owner);
  if (source.revisions.length === 0) throw new NotFoundError("V2 draft has not been created.");
  return source;
};
const read = (event) => {
  const programId = event.request.pathValue("programId");
  let result;
  event.app.runInTransaction((db) => {
    const owner = event.auth.id,
      source = draftSource(db, programId, owner);
    const authoring = require("./program-model-v2-draft-authoring.cjs");
    if (authoring.hasCanonical(db, programId)) {
      const current = authoring.selection(db, programId, owner);
      result = {
        schemaVersion: 2, kind: "v2_program_revision_state", programId, importable: false,
        ...current.structure, draftRevision: current.draftRevision, stateHash: current.basis.basisHash,
        receipts: source.revisions.map((r) => ({ operationId: r.operation_id, requestHash: r.request_hash, kind: r.kind })),
        revisionCount: source.revisions.length, executionEnabled: false, completionEnabled: false, offlineSyncAuthority: "unverified",
      };
      return;
    }
    const anchors = rows(db, "paideuo_v2_schedule_anchors", programId, owner);
    if (anchors.length > 1) throw new ApiError(409, "V2 schedule anchor requires reconciliation.");
    const anchor = anchors.length
      ? {
          startLocalDate: anchors[0].getString("start_local_date"),
          endLocalDate: anchors[0].getString("end_local_date"),
          timezone: anchors[0].getString("timezone"),
        }
      : null;
    const configuration = require(
      __hooks + "/program-model-v2-revision-transfer.cjs",
    ).readConfiguration(db, source, programId, owner, anchor);
    if (!configuration) {
      result = audit(source, programId);
      return;
    }
    if (source.compositions.length || source.compositionMembers.length)
      throw new ApiError(409, "Composed execution evidence cannot be omitted.");
    const graph = audit(
      { ...source, revisions: source.revisions.filter((r) => r.kind !== "composition_edit") },
      programId,
    );
    const byOperation = new Map(graph.receipts.map((r) => [r.operationId, r]));
    const receipts = source.revisions
      .slice(1)
      .map((r) =>
        r.kind === "composition_edit"
          ? { operationId: r.operation_id, requestHash: r.request_hash, kind: r.kind }
          : byOperation.get(r.operation_id),
      );
    if (receipts.some((r) => !r))
      throw new ApiError(409, "Configured V2 ledger requires reconciliation.");
    result = {
      ...graph,
      configuration,
      receipts,
      revisionCount: source.revisions.length,
      stateHash: hash({ programId, model: graph.model, receipts, configuration }),
    };
  });
  return event.json(200, result);
};
module.exports = { audit, read, draftSource };

