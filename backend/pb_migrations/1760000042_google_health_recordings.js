migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const sessions = app.findCollectionByNameOrId("paideuo_scheduled_sessions");
    app.save(
      new Collection({
        name: "paideuo_google_health_recordings",
        type: "base",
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
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_google_health_recording ON paideuo_google_health_recordings (owner, session)",
        ],
      }),
    );
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId("paideuo_google_health_recordings"));
  },
);
