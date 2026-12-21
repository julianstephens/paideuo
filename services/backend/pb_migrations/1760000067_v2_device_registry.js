// PMV2 device self-identification, not enrollment attestation.
// This inventory is explicitly provisional and never grants execution authority.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    app.save(
      new Collection({
        type: "base",
        name: "paideuo_v2_device_registry",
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
          { type: "text", name: "operation_id", required: true, max: 120 },
          { type: "text", name: "request_hash", required: true, max: 64 },
          { type: "text", name: "label", required: false, max: 120 },
          { type: "autodate", name: "created", onCreate: true },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_device_registry_key ON paideuo_v2_device_registry (program,device_key)",
          "CREATE UNIQUE INDEX idx_v2_device_registry_operation ON paideuo_v2_device_registry (program,operation_id)",
        ],
        listRule: '@request.auth.id != "" && owner = @request.auth.id',
        viewRule: '@request.auth.id != "" && owner = @request.auth.id',
        createRule: null,
        updateRule: null,
        deleteRule: null,
      }),
    );
  },
  (app) => app.delete(app.findCollectionByNameOrId("paideuo_v2_device_registry")),
);
