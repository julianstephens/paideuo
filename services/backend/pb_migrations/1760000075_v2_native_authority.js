// Additive native selection. Never reinterpret the migrated GPP marker.
// V2 tables are managed by native migrations, not the V1 collection export.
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

const nativePredicate = (table, row, depth = 0) => {
  if (table === "paideuo_programs")
    return "EXISTS (SELECT 1 FROM paideuo_v2_native_authority a WHERE a.program = " + row + ".id)";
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
        nativePredicate(parent, alias, depth + 1) +
        "))"
      );
    })
    .join(" OR ");
};
const fenceName = (table, action) => "pmv2_native_fence_" + table + "_" + action.toLowerCase();
migrate(
  (app) => {
    const relation = (name, collection) => ({
      type: "relation",
      name,
      collectionId: app.findCollectionByNameOrId(collection).id,
      required: true,
      maxSelect: 1,
    });
    const text = (name, max) => ({ type: "text", name, required: true, max });
    const number = (name) => ({ type: "number", name, required: true, min: 1, onlyInt: true });
    const privateRules = {
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
    };
    app.save(
      new Collection({
        type: "base",
        name: "paideuo_v2_activation_receipts",
        ...privateRules,
        fields: [
          relation("owner", "paideuo_users"),
          relation("program", "paideuo_programs"),
          relation("publication_receipt", "paideuo_v2_revisions"),
          text("operation_id", 120),
          text("request_hash", 64),
          text("basis_hash", 64),
          text("publication_fingerprint", 64),
          number("authority_version"),
          { type: "autodate", name: "created", onCreate: true, onUpdate: false },
          { type: "json", name: "basis", required: true, maxSize: 2000000 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_initial_activation_program ON paideuo_v2_activation_receipts (program)",
          "CREATE UNIQUE INDEX idx_v2_activation_operation ON paideuo_v2_activation_receipts (owner, program, operation_id)",
        ],
      }),
    );
    app.save(
      new Collection({
        type: "base",
        name: "paideuo_v2_native_authority",
        ...privateRules,
        fields: [
          relation("owner", "paideuo_users"),
          relation("program", "paideuo_programs"),
          relation("publication_receipt", "paideuo_v2_revisions"),
          relation("activation_receipt", "paideuo_v2_activation_receipts"),
          number("version"),
          text("basis_hash", 64),
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_native_authority_program ON paideuo_v2_native_authority (program)",
        ],
      }),
    );
    // Install separate native fences; do not replace any production cutover triggers.
    for (const table of Object.keys(edges))
      for (const action of ["INSERT", "UPDATE", "DELETE"]) {
        const rows = action === "INSERT" ? ["NEW"] : action === "DELETE" ? ["OLD"] : ["OLD", "NEW"];
        app
          .db()
          .newQuery(
            "CREATE TRIGGER " +
              fenceName(table, action) +
              " BEFORE " +
              action +
              " ON " +
              table +
              " WHEN " +
              rows.map((row) => "(" + nativePredicate(table, row) + ")").join(" OR ") +
              " BEGIN SELECT RAISE(ABORT, 'V1 workout writes are disabled for this native V2 program'); END",
          )
          .execute();
      }
    // Initial authority is immutable until a reviewed successor implements revision selection.
    for (const table of ["paideuo_v2_activation_receipts", "paideuo_v2_native_authority"])
      for (const action of ["UPDATE", "DELETE"])
        app
          .db()
          .newQuery(
            "CREATE TRIGGER pmv2_initial_" +
              table +
              "_" +
              action.toLowerCase() +
              " BEFORE " +
              action +
              " ON " +
              table +
              " BEGIN SELECT RAISE(ABORT, 'Native V2 initial authority is immutable'); END",
          )
          .execute();
  },
  (app) => {
    const authority = app.findCollectionByNameOrId("paideuo_v2_native_authority");
    const receipts = app.findCollectionByNameOrId("paideuo_v2_activation_receipts");
    if (
      app.findRecordsByFilter(authority.name, "", "", 1, 0).length ||
      app.findRecordsByFilter(receipts.name, "", "", 1, 0).length
    )
      throw Error(
        "Native V2 authority exists; restore a verified stopped backup instead of reversing this migration.",
      );
    for (const table of Object.keys(edges))
      for (const action of ["INSERT", "UPDATE", "DELETE"])
        app
          .db()
          .newQuery("DROP TRIGGER " + fenceName(table, action))
          .execute();
    for (const table of [authority.name, receipts.name])
      for (const action of ["UPDATE", "DELETE"])
        app
          .db()
          .newQuery("DROP TRIGGER pmv2_initial_" + table + "_" + action.toLowerCase())
          .execute();
    app.delete(authority);
    app.delete(receipts);
  },
);
