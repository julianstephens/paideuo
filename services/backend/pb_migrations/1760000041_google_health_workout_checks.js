migrate(
  (app) => {
    const connections = app.findCollectionByNameOrId("paideuo_google_health_connections");
    const sessions = app.findCollectionByNameOrId("paideuo_scheduled_sessions");
    connections.fields.add(new TextField({ name: "check_lease", hidden: true }));
    connections.fields.add(
      new NumberField({ name: "check_lease_until", onlyInt: true, hidden: true }),
    );
    app.save(connections);
    app.save(
      new Collection({
        name: "paideuo_google_health_workout_checks",
        type: "base",
        fields: [
          {
            type: "relation",
            name: "connection",
            collectionId: connections.id,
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
          { type: "json", name: "summary", maxSize: 65536 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_google_health_workout_check ON paideuo_google_health_workout_checks (connection, session)",
        ],
      }),
    );
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId("paideuo_google_health_workout_checks"));
    const connections = app.findCollectionByNameOrId("paideuo_google_health_connections");
    connections.fields.removeByName("check_lease");
    connections.fields.removeByName("check_lease_until");
    app.save(connections);
  },
);
