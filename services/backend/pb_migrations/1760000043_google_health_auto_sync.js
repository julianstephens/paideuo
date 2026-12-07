migrate(
  (app) => {
    const connections = app.findCollectionByNameOrId("paideuo_google_health_connections");
    connections.fields.add(new JSONField({ name: "auto_sync", maxSize: 256, hidden: true }));
    app.save(connections);

    const checks = app.findCollectionByNameOrId("paideuo_google_health_workout_checks");
    checks.fields.add(new NumberField({ name: "auto_start_at", onlyInt: true, hidden: true }));
    checks.fields.add(new NumberField({ name: "auto_next_at", onlyInt: true, hidden: true }));
    checks.addIndex("idx_google_health_auto_next", false, "auto_next_at", "auto_next_at > 0");
    app.save(checks);
  },
  (app) => {
    const checks = app.findCollectionByNameOrId("paideuo_google_health_workout_checks");
    checks.removeIndex("idx_google_health_auto_next");
    checks.fields.removeByName("auto_next_at");
    checks.fields.removeByName("auto_start_at");
    app.save(checks);

    const connections = app.findCollectionByNameOrId("paideuo_google_health_connections");
    connections.fields.removeByName("auto_sync");
    app.save(connections);
  },
);
