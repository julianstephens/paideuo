// Immutable, non-authorizing owner assertions about a specific roster snapshot.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    app.save(
      new Collection({
        type: "base",
        name: "paideuo_v2_device_roster_assertions",
        fields: [
          { type: "relation", name: "owner", collectionId: users.id, required: true, maxSelect: 1 },
          {
            type: "relation",
            name: "program",
            collectionId: programs.id,
            required: true,
            maxSelect: 1,
          },
          { type: "text", name: "operation_id", required: true, max: 120 },
          { type: "text", name: "roster_hash", required: true, max: 64 },
          { type: "text", name: "request_hash", required: true, max: 64 },
          { type: "json", name: "device_keys", required: true, maxSize: 150000 },
          { type: "autodate", name: "created", onCreate: true },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_device_roster_operation ON paideuo_v2_device_roster_assertions (program,operation_id)",
        ],
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
      }),
    );
  },
  (app) => app.delete(app.findCollectionByNameOrId("paideuo_v2_device_roster_assertions")),
);
