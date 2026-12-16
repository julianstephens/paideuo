// #135: Durable V2 execution identities are independent of V1 calendar IDs.
// No public write rule or publication route: only an audited future V2-only
// transaction may stage these rows after the consumer/cutover gates pass.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    const collection = new Collection({
      type: "base",
      name: "paideuo_v2_execution_staging",
      fields: [
        { type: "relation", name: "owner", collectionId: users.id, required: true, maxSelect: 1 },
        {
          type: "relation",
          name: "program",
          collectionId: programs.id,
          required: true,
          maxSelect: 1,
        },
        { type: "text", name: "logical_key", required: true, max: 240 },
        { type: "text", name: "host_identity", required: true, max: 120 },
        { type: "text", name: "planned_local_date", required: true, max: 10 },
        { type: "text", name: "timezone", required: true, max: 100 },
        { type: "text", name: "preflight_hash", required: true, max: 64 },
        { type: "json", name: "member_snapshots", required: true, maxSize: 1024 * 1024 },
        {
          type: "select",
          name: "state",
          required: true,
          maxSelect: 1,
          values: ["staged", "cancelled"],
        },
        { type: "number", name: "revision", required: true, min: 1, onlyInt: true },
        { type: "text", name: "operation_id", required: true, max: 120 },
        { type: "autodate", name: "created", onCreate: true },
        { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_v2_execution_staging_key ON paideuo_v2_execution_staging (program, logical_key)",
        "CREATE INDEX idx_v2_execution_staging_owner_day ON paideuo_v2_execution_staging (owner, planned_local_date)",
      ],
      listRule: '@request.auth.id != "" && owner = @request.auth.id',
      viewRule: '@request.auth.id != "" && owner = @request.auth.id',
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
    app.save(collection);
  },
  (app) => app.delete(app.findCollectionByNameOrId("paideuo_v2_execution_staging")),
);
