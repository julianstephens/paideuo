migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    app.save(
      new Collection({
        name: "paideuo_google_health_exercises",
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
          { type: "text", name: "health_account", required: true, max: 63 },
          { type: "text", name: "resource_name", required: true, max: 500 },
          { type: "text", name: "civil_start_date", required: true, max: 10 },
          { type: "text", name: "content_hash", required: true, max: 64 },
          { type: "text", name: "provider_updated_at", max: 40 },
          { type: "json", name: "exercise", required: true, maxSize: 8192 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_google_health_exercise_identity ON paideuo_google_health_exercises (owner, health_account, resource_name)",
          "CREATE INDEX idx_google_health_exercise_date ON paideuo_google_health_exercises (owner, health_account, civil_start_date)",
        ],
      }),
    );
    const recordings = app.findCollectionByNameOrId("paideuo_google_health_recordings");
    recordings.fields.add(new TextField({ name: "content_hash", max: 64, hidden: true }));
    app.save(recordings);
  },
  (app) => {
    const recordings = app.findCollectionByNameOrId("paideuo_google_health_recordings");
    recordings.fields.removeByName("content_hash");
    app.save(recordings);
    app.delete(app.findCollectionByNameOrId("paideuo_google_health_exercises"));
  },
);
