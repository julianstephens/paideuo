// Recovery activity evidence is independent of workout completion and check-ins.
// An occurrence retains its original published snapshot even across revisions.
migrate(
  (app) => {
    const name = "paideuo_v2_recovery_logs";
    app.save(
      new Collection({
        type: "base",
        name,
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          {
            type: "relation",
            name: "owner",
            collectionId: app.findCollectionByNameOrId("paideuo_users").id,
            required: true,
            maxSelect: 1,
          },
          { type: "text", name: "occurrence_key", required: true, max: 64 },
          { type: "text", name: "scheduled_date", required: true, max: 10 },
          { type: "number", name: "version", required: true, onlyInt: true, min: 1 },
          { type: "text", name: "operation_id", required: true, max: 120 },
          { type: "text", name: "request_hash", required: true, max: 64 },
          { type: "text", name: "content_hash", required: true, max: 64 },
          { type: "json", name: "request", required: true, maxSize: 262144 },
          { type: "json", name: "payload", required: true, maxSize: 1048576 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_recovery_log_version ON " +
            name +
            " (owner, occurrence_key, version)",
          "CREATE UNIQUE INDEX idx_v2_recovery_log_operation ON " + name + " (owner, operation_id)",
          "CREATE INDEX idx_v2_recovery_log_date ON " + name + " (owner, scheduled_date)",
        ],
      }),
    );
    for (const action of ["update", "delete"])
      app
        .db()
        .newQuery(
          "CREATE TRIGGER pmv2_recovery_log_" +
            action +
            " BEFORE " +
            action +
            " ON " +
            name +
            " BEGIN SELECT RAISE(ABORT, 'Recovery log revision is immutable'); END",
        )
        .execute();
  },
  (app) => {
    const name = "paideuo_v2_recovery_logs";
    if (app.findRecordsByFilter(name, "", "", 1, 0).length)
      throw Error("Restore the verified stopped backup instead.");
    app.delete(app.findCollectionByNameOrId(name));
  },
);
