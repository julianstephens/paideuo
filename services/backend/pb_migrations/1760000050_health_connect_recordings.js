migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const sessions = app.findCollectionByNameOrId("paideuo_scheduled_sessions");
    app.save(
      new Collection({
        type: "base",
        name: "paideuo_health_connect_recordings",
        fields: [
          {
            type: "relation",
            name: "owner",
            collectionId: users.id,
            required: true,
            maxSelect: 1,
            cascadeDelete: true,
          },
          {
            type: "relation",
            name: "session",
            collectionId: sessions.id,
            required: true,
            maxSelect: 1,
            cascadeDelete: true,
          },
          { type: "json", name: "recording", required: true, maxSize: 4194304 },
          { type: "text", name: "content_hash", required: true, max: 128 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_health_connect_workout ON paideuo_health_connect_recordings (owner, session)",
        ],
      }),
    );
  },
  (app) => app.delete(app.findCollectionByNameOrId("paideuo_health_connect_recordings")),
);
