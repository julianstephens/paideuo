// PMV2: future V2 results are separate from the V1 calendar and recordings.
// This storage is deliberately server-only; V2 publication does NOT confer
// completion/write permission. No activation path is provided by this migration.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    const reservations = app.findCollectionByNameOrId("paideuo_v2_execution_reservations");
    const published = app.findCollectionByNameOrId("paideuo_v2_published_executions");
    const collection = new Collection({
      type: "base",
      name: "paideuo_v2_execution_results",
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
          name: "execution",
          collectionId: reservations.id,
          required: true,
          maxSelect: 1,
        },
        {
          type: "relation",
          name: "publication",
          collectionId: published.id,
          required: true,
          maxSelect: 1,
        },
        { type: "text", name: "attempt_id", required: true, max: 240 },
        { type: "text", name: "operation_id", required: true, max: 240 },
        { type: "text", name: "request_hash", required: true, max: 64 },
        { type: "text", name: "snapshot_hash", required: true, max: 64 },
        { type: "json", name: "evidence", required: true, maxSize: 1024 * 1024 },
        { type: "json", name: "acknowledgement", required: true, maxSize: 1024 * 1024 },
        { type: "number", name: "execution_revision", required: true, min: 1, onlyInt: true },
        { type: "autodate", name: "created", onCreate: true },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_v2_results_operation ON paideuo_v2_execution_results (program,operation_id)",
        "CREATE UNIQUE INDEX idx_v2_results_attempt ON paideuo_v2_execution_results (execution,attempt_id)",
        "CREATE INDEX idx_v2_results_owner_exec ON paideuo_v2_execution_results (owner,execution)",
      ],
      listRule: '@request.auth.id != "" && owner = @request.auth.id',
      viewRule: '@request.auth.id != "" && owner = @request.auth.id',
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
    app.save(collection);
  },
  (app) => app.delete(app.findCollectionByNameOrId("paideuo_v2_execution_results")),
);
