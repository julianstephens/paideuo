// Review facts/decisions are append-only. Derived period totals remain read
// models. Nothing in this migration rewrites publications or old reviews.
migrate(
  (app) => {
    const owner = app.findCollectionByNameOrId("paideuo_users").id;
    for (const kind of [
      "progression_rules",
      "training_period_reviews",
      "review_decisions",
      "goal_assessments",
    ]) {
      const name = "paideuo_v2_" + kind;
      const extra =
        kind === "progression_rules"
          ? []
          : [{ type: "json", name: "request", required: true, maxSize: 262144 }];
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
            { type: "relation", name: "owner", collectionId: owner, required: true, maxSelect: 1 },
            { type: "text", name: "entity_key", required: true, max: 120 },
            { type: "number", name: "version", required: true, onlyInt: true, min: 1 },
            { type: "text", name: "operation_id", required: true, max: 120 },
            { type: "text", name: "request_hash", required: true, max: 64 },
            { type: "text", name: "content_hash", required: true, max: 64 },
            { type: "json", name: "payload", required: true, maxSize: 1048576 },
            ...extra,
          ],
          indexes: [
            "CREATE UNIQUE INDEX idx_v2_" +
              kind +
              "_version ON " +
              name +
              " (owner, entity_key, version)",
            "CREATE UNIQUE INDEX idx_v2_" +
              kind +
              "_operation ON " +
              name +
              " (owner, operation_id)",
          ],
        }),
      );
      for (const action of ["UPDATE", "DELETE"])
        app
          .db()
          .newQuery(
            "CREATE TRIGGER pmv2_" +
              kind +
              "_" +
              action.toLowerCase() +
              " BEFORE " +
              action +
              " ON " +
              name +
              " BEGIN SELECT RAISE(ABORT, 'Review revision is immutable'); END",
          )
          .execute();
    }
  },
  (app) => {
    const names = [
      "progression_rules",
      "training_period_reviews",
      "review_decisions",
      "goal_assessments",
    ].map((x) => "paideuo_v2_" + x);
    for (const name of names)
      if (app.findRecordsByFilter(name, "", "", 1, 0).length)
        throw Error("Restore the verified stopped backup instead.");
    for (const name of names) app.delete(app.findCollectionByNameOrId(name));
  },
);
