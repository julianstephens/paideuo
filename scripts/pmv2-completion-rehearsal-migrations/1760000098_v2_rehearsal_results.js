// Disposable candidate migration only; never copy into production migrations.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    const reservations = app.findCollectionByNameOrId("paideuo_v2_execution_reservations");
    const published = app.findCollectionByNameOrId("paideuo_v2_published_executions");
    const collection = new Collection({
      type: "base",
      name: "paideuo_v2_rehearsal_results",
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
        "CREATE UNIQUE INDEX idx_v2_rehearsal_results_operation ON paideuo_v2_rehearsal_results (program,operation_id)",
        "CREATE UNIQUE INDEX idx_v2_rehearsal_results_attempt ON paideuo_v2_rehearsal_results (execution,attempt_id)",
        "CREATE INDEX idx_v2_rehearsal_results_owner_exec ON paideuo_v2_rehearsal_results (owner,execution)",
      ],
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
    app.save(collection);
  },
  (app) => app.delete(app.findCollectionByNameOrId("paideuo_v2_rehearsal_results")),
);
