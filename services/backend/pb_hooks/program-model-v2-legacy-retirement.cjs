/* oxlint-disable import/no-commonjs */
// Legacy tables remain readable for existing V1 programs and standalone
// workouts. A native genesis or publication must never acquire V1 rows.
const programPaths = Object.freeze({
  paideuo_blocks: ["program"],
  paideuo_program_weeks: ["block.program"],
  paideuo_session_slots: ["block.program"],
  paideuo_session_prescriptions: ["program_week.block.program", "slot.block.program"],
  paideuo_training_components: [
    "prescription.program_week.block.program",
    "prescription.slot.block.program",
  ],
  paideuo_program_schedules: ["program"],
  paideuo_schedule_revision_receipts: ["schedule.program"],
  paideuo_scheduled_sessions: ["schedule.program"],
  paideuo_session_completions: ["session.schedule.program"],
  paideuo_workout_component_results: ["session.schedule.program"],
  paideuo_v2_cutover_authority: ["program"],
  paideuo_v2_legacy_history: ["program"],
  paideuo_v2_legacy_execution_identities: ["program"],
  paideuo_v2_legacy_occurrence_evidence: ["program"],
});
const standalonePaths = {
  paideuo_scheduled_sessions: "",
  paideuo_session_completions: "session.",
  paideuo_workout_component_results: "session.",
};
const rows = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const exists = (db, table) => typeof db.hasTable === "function" && db.hasTable(table);
const programRows = (db, table, programId) =>
  exists(db, table) ? rows(db, table, "program = {:programId}", { programId }) : [];
const mode = (db, programId) => {
  const revisions = programRows(db, "paideuo_v2_revisions", programId);
  let canonical = false,
    phased = false;
  for (const r of revisions) {
    phased ||= r.getString("operation_id").startsWith("phase-details:");
    const raw = r.getString("after_state");
    if (!raw) continue;
    let state;
    try {
      state = JSON.parse(raw);
    } catch {
      throw new ApiError(409, "Legacy retirement requires revision reconciliation.");
    }
    canonical ||=
      state?.kind === "native_canonical_draft" || !!state?.phasePublication?.canonicalDraft;
  }
  const native = programRows(db, "paideuo_v2_native_authority", programId).length > 0;
  const anchored = programRows(db, "paideuo_v2_schedule_anchors", programId).some((r) =>
    r.getString("operation_id").startsWith("native-create:"),
  );
  if (native) return "native_publication";
  if (canonical) return "canonical_draft";
  if (phased || anchored) return "native_compatibility_draft";
  if (programRows(db, "paideuo_v2_cutover_authority", programId).length) return "migrated_legacy";
  return "legacy_compatible";
};
const nativeMode = (value) =>
  ["native_publication", "canonical_draft", "native_compatibility_draft"].includes(value);
const assertLegacyWritable = (db, programId) => {
  if (nativeMode(mode(db, programId)))
    throw new ApiError(
      409,
      "Legacy program writes are retired for native V2 programs. Use the canonical V2 authoring and execution APIs.",
    );
};
const countProgram = (db, table, paths, programId) =>
  exists(db, table)
    ? rows(db, table, paths.map((p) => p + " = {:programId}").join(" || "), { programId }).length
    : 0;
// A per-owner, read-only audit. It never claims global removal readiness: a
// zero count cannot establish that installed clients and schema references
// no longer depend on a table. Physical drops require a stopped migration.
const read = (event) => {
  let result;
  event.app.runInTransaction((db) => {
    const owner = event.auth.id;
    const programs = rows(db, "paideuo_programs", "owner = {:owner}", { owner }).map((p) => {
      if (p.getString("owner") !== owner)
        throw new ApiError(409, "Legacy retirement ownership requires reconciliation.");
      const authority = mode(db, p.id);
      const legacyRows = Object.fromEntries(
        Object.entries(programPaths).map(([table, paths]) => [
          table,
          countProgram(db, table, paths, p.id),
        ]),
      );
      const remainingRows = Object.values(legacyRows).reduce((sum, n) => sum + n, 0);
      return {
        programId: p.id,
        authority,
        legacyRows,
        remainingRows,
        disposition: nativeMode(authority)
          ? remainingRows
            ? "reconciliation_required"
            : "retired_for_program"
          : "compatibility_required",
      };
    });
    const standalone = Object.fromEntries(
      Object.entries(standalonePaths).map(([table, prefix]) => [
        table,
        exists(db, table)
          ? rows(db, table, prefix + "owner = {:owner} && " + prefix + 'schedule = ""', { owner })
              .length
          : 0,
      ]),
    );
    result = {
      programs,
      standalone,
      physicalRemovalReady: false,
      blockers: [
        ...(programs.some((p) => p.disposition === "compatibility_required")
          ? ["legacy_program_consumers"]
          : []),
        ...(programs.some((p) => p.disposition === "reconciliation_required")
          ? ["native_residual_legacy_rows"]
          : []),
        ...(Object.values(standalone).some(Boolean) ? ["standalone_workout_history"] : []),
        "client_and_schema_dependency_verification",
      ],
      canonicalAuthoring: {
        read: "get_program_structural_revision",
        save: "save_program_structural_draft",
        preview: "preview_program_structural_revision",
        commit: "commit_program_structural_revision",
      },
    };
  });
  return event.json(200, result);
};
module.exports = { programPaths, mode, nativeMode, assertLegacyWritable, read };
