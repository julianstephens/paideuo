// #135: Immutable published V2 snapshots with no Android execution rights.
// No V1 scheduled-session relation, no client mutations, no offline authority.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    const reservations = app.findCollectionByNameOrId("paideuo_v2_execution_reservations");
    const collection = new Collection({
      type: "base",
      name: "paideuo_v2_published_executions",
      fields: [
        { type: "relation", name: "owner", collectionId: users.id, required: true, maxSelect: 1 },
        {
          type: "relation",
          name: "program",
          collectionId: programs.id,
          required: true,
          maxSelect: 1,
        },
        {
          type: "relation",
          name: "reservation",
          collectionId: reservations.id,
          required: true,
          maxSelect: 1,
        },
        { type: "text", name: "logical_key", required: true, max: 240 },
        { type: "text", name: "execution_key", required: true, max: 240 },
        { type: "text", name: "snapshot_hash", required: true, max: 64 },
        { type: "json", name: "snapshot", required: true, maxSize: 1024 * 1024 },
        { type: "text", name: "operation_id", required: true, max: 120 },
        { type: "number", name: "revision", required: true, min: 1, onlyInt: true },
        { type: "autodate", name: "created", onCreate: true },
        { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_v2_published_reservation ON paideuo_v2_published_executions (reservation)",
        "CREATE UNIQUE INDEX idx_v2_published_logical ON paideuo_v2_published_executions (program,logical_key)",
        "CREATE UNIQUE INDEX idx_v2_published_execution ON paideuo_v2_published_executions (execution_key)",
      ],
      listRule: '@request.auth.id != "" && owner = @request.auth.id',
      viewRule: '@request.auth.id != "" && owner = @request.auth.id',
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
    app.save(collection);
    const rev = app.findCollectionByNameOrId("paideuo_v2_revisions");
    const kind = rev.fields.getByName("kind");
    if (!kind.values.includes("publish")) kind.values.push("publish");
    app.save(rev);
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId("paideuo_v2_published_executions"));
    const rev = app.findCollectionByNameOrId("paideuo_v2_revisions");
    const kind = rev.fields.getByName("kind");
    kind.values = kind.values.filter((value) => value !== "publish");
    app.save(rev);
  },
);
