// Retire V1 program and migration-only writes as soon as a native V2
// genesis exists, not just after activation. Retain historical collections:
// unconverted programs and standalone workout records still depend on them.
const retirementEdges = {
  paideuo_blocks: [["program", "paideuo_programs"]],
  paideuo_program_weeks: [["block", "paideuo_blocks"]],
  paideuo_session_slots: [["block", "paideuo_blocks"]],
  paideuo_session_prescriptions: [
    ["program_week", "paideuo_program_weeks"],
    ["slot", "paideuo_session_slots"],
  ],
  paideuo_training_components: [["prescription", "paideuo_session_prescriptions"]],
  paideuo_program_schedules: [["program", "paideuo_programs"]],
  paideuo_schedule_revision_receipts: [["schedule", "paideuo_program_schedules"]],
  paideuo_scheduled_sessions: [["schedule", "paideuo_program_schedules"]],
  paideuo_session_completions: [["session", "paideuo_scheduled_sessions"]],
  paideuo_workout_component_results: [["session", "paideuo_scheduled_sessions"]],
  paideuo_v2_cutover_authority: [["program", "paideuo_programs"]],
  paideuo_v2_legacy_history: [["program", "paideuo_programs"]],
  paideuo_v2_legacy_execution_identities: [["program", "paideuo_programs"]],
  paideuo_v2_legacy_occurrence_evidence: [["program", "paideuo_programs"]],
};
const retirementPredicate = (table, row, depth = 0) => {
  if (table === "paideuo_programs") {
    const program = row + ".id";
    return (
      "(EXISTS (SELECT 1 FROM paideuo_v2_native_authority a WHERE a.program = " +
      program +
      ") OR " +
      "EXISTS (SELECT 1 FROM paideuo_v2_schedule_anchors a WHERE a.program = " +
      program +
      " AND a.operation_id GLOB 'native-create:*') OR " +
      "EXISTS (SELECT 1 FROM paideuo_v2_revisions r WHERE r.program = " +
      program +
      " AND (" +
      "r.operation_id GLOB 'phase-details:*' OR CASE WHEN json_valid(r.after_state) THEN " +
      "(json_extract(r.after_state, '$.kind') = 'native_canonical_draft' OR " +
      "json_type(r.after_state, '$.phasePublication.canonicalDraft') = 'object') ELSE 0 END)))"
    );
  }
  return retirementEdges[table]
    .map(([field, parent], i) => {
      const alias = "ret" + depth + "_" + i;
      return (
        "EXISTS (SELECT 1 FROM " +
        parent +
        " " +
        alias +
        " WHERE " +
        alias +
        ".id = " +
        row +
        "." +
        field +
        " AND (" +
        retirementPredicate(parent, alias, depth + 1) +
        "))"
      );
    })
    .join(" OR ");
};
const retirementTrigger = (table, action) => "pmv2_retire_" + table + "_" + action.toLowerCase();
migrate(
  (app) => {
    for (const table of Object.keys(retirementEdges)) {
      for (const action of ["INSERT", "UPDATE", "DELETE"]) {
        const rows = action === "INSERT" ? ["NEW"] : action === "DELETE" ? ["OLD"] : ["OLD", "NEW"];
        app
          .db()
          .newQuery(
            "CREATE TRIGGER " +
              retirementTrigger(table, action) +
              " BEFORE " +
              action +
              " ON " +
              table +
              " WHEN " +
              rows.map((row) => "(" + retirementPredicate(table, row) + ")").join(" OR ") +
              " BEGIN SELECT RAISE(ABORT, 'Legacy program writes are retired for native V2 programs'); END",
          )
          .execute();
      }
    }
  },
  (app) => {
    // Remove only this migration's additive fences. No data is rewritten.
    for (const table of Object.keys(retirementEdges))
      for (const action of ["INSERT", "UPDATE", "DELETE"])
        app
          .db()
          .newQuery("DROP TRIGGER " + retirementTrigger(table, action))
          .execute();
  },
);
