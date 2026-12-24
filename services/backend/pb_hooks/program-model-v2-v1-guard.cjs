/* oxlint-disable import/no-commonjs */
// Each edge leads toward a V1 program. Empty schedule means a standalone
// workout; nutrition, independent measurements and other programs stay writable.
const edges = {
  paideuo_programs: [],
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
  paideuo_heart_rate_recordings: [["session", "paideuo_scheduled_sessions"]],
  paideuo_heart_rate_component_ranges: [["session", "paideuo_scheduled_sessions"]],
  paideuo_google_health_workout_checks: [["session", "paideuo_scheduled_sessions"]],
  paideuo_google_health_recordings: [["session", "paideuo_scheduled_sessions"]],
  paideuo_google_health_exercise_links: [["session", "paideuo_scheduled_sessions"]],
  paideuo_health_connect_recordings: [["session", "paideuo_scheduled_sessions"]],
  paideuo_program_duplications: [
    ["source", "paideuo_programs"],
    ["copy", "paideuo_programs"],
  ],
};
const programIds = (db, table, record) => {
  if (table === "paideuo_programs") return [record.id];
  return edges[table].flatMap(([field, parent]) => {
    const id = record.getString(field);
    if (!id) return [];
    // PocketBase can run dependent delete hooks after their parent has
    // already been removed. A missing intermediate row is not a surviving
    // relationship to a program. Check every remaining path, matching the
    // independent SQL fences' EXISTS predicates. Do not swallow query errors.
    // Direct program IDs remain checkable without fetching the parent.
    if (parent === "paideuo_programs") return [id];
    const records = db.findRecordsByFilter(parent, "id = {:id}", "", 1, 0, { id });
    return records.flatMap((r) => programIds(db, parent, r));
  });
};
const guard = (db, table, record, original = null) => {
  // Native drafts never need the V1 child collections. Return a useful HTTP
  // conflict before the independent SQL fence blocks internal/older writers.
  if (typeof db.hasTable === "function" && table !== "paideuo_programs" &&
      db.hasTable("paideuo_v2_schedule_anchors") && db.hasTable("paideuo_v2_revisions")) {
    const retirement = require("./program-model-v2-legacy-retirement.cjs");
    if (Object.hasOwn(retirement.programPaths, table)) {
      const ids = new Set([...programIds(db, table, record),
        ...(original ? programIds(db, table, original) : [])]);
      for (const programId of ids) retirement.assertLegacyWritable(db, programId);
    }
  }
  // Restored V1 databases may not yet have applied the V2 schema migration.
  // The SQLite fences independently protect an activated copy.
  try {
    db.findCollectionByNameOrId("paideuo_v2_cutover_authority");
  } catch {
    return;
  }
  if (!db.findRecordsByFilter("paideuo_v2_cutover_authority", "", "id", 1, 0).length) return;
  const ids = new Set([
    ...programIds(db, table, record),
    ...(original ? programIds(db, table, original) : []),
  ]);
  for (const programId of ids)
    if (
      db.findRecordsByFilter("paideuo_v2_cutover_authority", "program = {:programId}", "id", 1, 0, {
        programId,
      }).length
    )
      throw new ApiError(409, "V1 workout writes are disabled for this V2 program.");
};
// Also install SQLite-level fences on the stopped cutover candidate. They
// cover internal/cascade writes and old binaries, not just HTTP handlers.
// All identifiers below are from the fixed graph, never user-supplied.
const predicate = (table, row, depth = 0) => {
  if (table === "paideuo_programs")
    return "EXISTS (SELECT 1 FROM paideuo_v2_cutover_authority a WHERE a.program = " + row + ".id)";
  return edges[table]
    .map(([field, parent], i) => {
      const alias = "p" + depth + "_" + i;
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
        predicate(parent, alias, depth + 1) +
        "))"
      );
    })
    .join(" OR ");
};
const triggerStatements = () =>
  Object.keys(edges).flatMap((table) =>
    ["INSERT", "UPDATE", "DELETE"].map((action) => {
      const rows = action === "INSERT" ? ["NEW"] : action === "DELETE" ? ["OLD"] : ["OLD", "NEW"];
      return (
        "CREATE TRIGGER pmv2_fence_" +
        table +
        "_" +
        action.toLowerCase() +
        " BEFORE " +
        action +
        " ON " +
        table +
        " WHEN " +
        rows.map((row) => "(" + predicate(table, row) + ")").join(" OR ") +
        " BEGIN SELECT RAISE(ABORT, 'V1 workout writes are disabled for this V2 program'); END"
      );
    }),
  );
module.exports = { edges, guard, triggerStatements };

