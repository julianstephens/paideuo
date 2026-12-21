// A bearer-secret *possession observation* for a declared V2 installation.
// This is not hardware attestation, proof of all devices, or execution authority.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    app.save(
      new Collection({
        type: "base",
        name: "paideuo_v2_device_credentials",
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
          { type: "text", name: "credential_hash", required: true, max: 64 },
          { type: "autodate", name: "created", onCreate: true },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_device_credential_key ON paideuo_v2_device_credentials (program,device_key)",
          "CREATE UNIQUE INDEX idx_v2_device_credential_op ON paideuo_v2_device_credentials (program,operation_id)",
        ],
        // The credential hash is not exposed through collection APIs, even to
        // its owner; proof and enrollment only use authenticated hook routes.
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
      }),
    );
  },
  (app) => app.delete(app.findCollectionByNameOrId("paideuo_v2_device_credentials")),
);
