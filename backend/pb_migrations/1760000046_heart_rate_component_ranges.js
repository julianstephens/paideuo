migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const workouts = app.findCollectionByNameOrId("paideuo_scheduled_sessions");
    app.save(
      new Collection({
        name: "paideuo_heart_rate_component_ranges",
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
            collectionId: workouts.id,
            required: true,
            maxSelect: 1,
            cascadeDelete: true,
          },
          { type: "text", name: "revision", required: true, max: 32 },
          { type: "json", name: "basis", required: true, maxSize: 1024 },
          { type: "json", name: "ranges", maxSize: 262144 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_hr_component_ranges_workout ON paideuo_heart_rate_component_ranges (owner, session)",
        ],
      }),
    );
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId("paideuo_heart_rate_component_ranges"));
  },
);
