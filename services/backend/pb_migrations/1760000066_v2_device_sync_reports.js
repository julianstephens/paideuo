// V2 offline device observations are untrusted reports, not execution grants.
// Append-only and owner-scoped. No device report can activate a published workout.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    const collection = new Collection({
      type: "base",
      name: "paideuo_v2_device_sync_reports",
      fields: [
        { type: "relation", name: "owner", collectionId: users.id, required: true, maxSelect: 1 },
        {
          type: "relation",
          name: "program",
          collectionId: programs.id,
          required: true,
          maxSelect: 1,
        },
        { type: "text", name: "device_key", required: true, max: 120 },
        { type: "number", name: "sequence", required: true, min: 1, onlyInt: true },
        { type: "text", name: "operation_id", required: true, max: 120 },
        { type: "text", name: "request_hash", required: true, max: 64 },
        { type: "text", name: "publication_hash", required: true, max: 64 },
        { type: "json", name: "pending_attempt_ids", required: false, maxSize: 1024 * 1024 },
        { type: "number", name: "pending_count", required: false, min: 0, onlyInt: true },
        { type: "text", name: "queue_hash", required: true, max: 64 },
        { type: "autodate", name: "created", onCreate: true },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_v2_device_report_seq ON paideuo_v2_device_sync_reports (program,device_key,sequence)",
        "CREATE UNIQUE INDEX idx_v2_device_report_op ON paideuo_v2_device_sync_reports (program,operation_id)",
        "CREATE INDEX idx_v2_device_report_owner ON paideuo_v2_device_sync_reports (owner,program)",
      ],
      listRule: '@request.auth.id != "" && owner = @request.auth.id',
      viewRule: '@request.auth.id != "" && owner = @request.auth.id',
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
    app.save(collection);
  },
  (app) => app.delete(app.findCollectionByNameOrId("paideuo_v2_device_sync_reports")),
);
