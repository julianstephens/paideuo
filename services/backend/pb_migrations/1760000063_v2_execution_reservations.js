// #135: independent, non-executable identities reserved for future V2
// publication. No calendar/session relation and no client write rule.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    const staging = app.findCollectionByNameOrId("paideuo_v2_execution_staging");
    const collection = new Collection({
      type: "base",
      name: "paideuo_v2_execution_reservations",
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
          name: "staging",
          collectionId: staging.id,
          required: true,
          maxSelect: 1,
        },
        { type: "text", name: "logical_key", required: true, max: 240 },
        { type: "text", name: "execution_key", required: true, max: 240 },
        { type: "text", name: "snapshot_hash", required: true, max: 64 },
        { type: "text", name: "operation_id", required: true, max: 120 },
        {
          type: "select",
          name: "state",
          required: true,
          maxSelect: 1,
          values: ["reserved", "retired"],
        },
        { type: "number", name: "revision", required: true, min: 1, onlyInt: true },
        { type: "autodate", name: "created", onCreate: true },
        { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_v2_execution_reservations_staging ON paideuo_v2_execution_reservations (staging)",
        "CREATE UNIQUE INDEX idx_v2_execution_reservations_logical ON paideuo_v2_execution_reservations (program,logical_key)",
        "CREATE UNIQUE INDEX idx_v2_execution_reservations_exec ON paideuo_v2_execution_reservations (execution_key)",
      ],
      listRule: '@request.auth.id != "" && owner = @request.auth.id',
      viewRule: '@request.auth.id != "" && owner = @request.auth.id',
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
    app.save(collection);
  },
  (app) => app.delete(app.findCollectionByNameOrId("paideuo_v2_execution_reservations")),
);
