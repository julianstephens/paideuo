migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const owner = {
      type: "relation",
      name: "owner",
      collectionId: users.id,
      required: true,
      maxSelect: 1,
      cascadeDelete: true,
    };
    const account = { type: "text", name: "health_account", required: true, max: 63 };
    app.save(
      new Collection({
        name: "paideuo_google_health_recovery",
        type: "base",
        fields: [
          owner,
          account,
          { type: "text", name: "category", required: true, max: 20 },
          { type: "text", name: "resource_name", required: true, max: 500 },
          { type: "text", name: "civil_date", required: true, max: 10 },
          { type: "json", name: "reading", required: true, maxSize: 1024 * 1024 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_gh_recovery_identity ON paideuo_google_health_recovery (owner, health_account, category, resource_name)",
          "CREATE INDEX idx_gh_recovery_date ON paideuo_google_health_recovery (owner, health_account, civil_date)",
        ],
      }),
    );
    app.save(
      new Collection({
        name: "paideuo_google_health_weight_exports",
        type: "base",
        fields: [
          owner,
          account,
          { type: "text", name: "civil_date", required: true, max: 10 },
          { type: "number", name: "next_at", onlyInt: true },
          { type: "json", name: "delivery", required: true, maxSize: 8192 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_gh_weight_export_identity ON paideuo_google_health_weight_exports (owner, health_account, civil_date)",
          "CREATE INDEX idx_gh_weight_export_queue ON paideuo_google_health_weight_exports (owner, health_account, next_at) WHERE next_at > 0",
        ],
      }),
    );
    const connection = app.findCollectionByNameOrId("paideuo_google_health_connections");
    connection.fields.add(new JSONField({ name: "recovery_sync", hidden: true, maxSize: 16384 }));
    connection.fields.add(
      new NumberField({ name: "recovery_next_at", hidden: true, onlyInt: true }),
    );
    app.save(connection);
    const checkIns = app.findCollectionByNameOrId("paideuo_daily_recovery");
    checkIns.fields.add(new JSONField({ name: "weight_source", hidden: true, maxSize: 4096 }));
    app.save(checkIns);
  },
  (app) => {
    for (const name of ["paideuo_google_health_recovery", "paideuo_google_health_weight_exports"]) {
      app.delete(app.findCollectionByNameOrId(name));
    }
    const connection = app.findCollectionByNameOrId("paideuo_google_health_connections");
    connection.fields.removeByName("recovery_sync");
    connection.fields.removeByName("recovery_next_at");
    app.save(connection);
    const checkIns = app.findCollectionByNameOrId("paideuo_daily_recovery");
    checkIns.fields.removeByName("weight_source");
    app.save(checkIns);
  },
);
