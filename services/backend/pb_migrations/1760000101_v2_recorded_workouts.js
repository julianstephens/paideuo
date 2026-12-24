// Historical recorded workouts are not executable reservations or device attempts.
migrate(
  (app) => {
    const name = "paideuo_v2_recorded_workouts";
    const relation = (field, collection) => ({
      type: "relation",
      name: field,
      collectionId: app.findCollectionByNameOrId(collection).id,
      required: true,
      maxSelect: 1,
    });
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
          relation("owner", "paideuo_users"),
          relation("program", "paideuo_programs"),
          { type: "json", name: "record", required: true, maxSize: 16777216 },
          { type: "text", name: "record_hash", required: true, max: 64 },
        ],
        indexes: ["CREATE INDEX idx_v2_recorded_program ON " + name + " (owner,program)"],
      }),
    );
    for (const action of ["UPDATE", "DELETE"])
      app
        .db()
        .newQuery(
          "CREATE TRIGGER pmv2_recorded_" +
            action.toLowerCase() +
            " BEFORE " +
            action +
            " ON " +
            name +
            " BEGIN SELECT RAISE(ABORT, 'Recorded workout evidence is immutable'); END",
        )
        .execute();
  },
  (app) => {
    const name = "paideuo_v2_recorded_workouts";
    if (app.findRecordsByFilter(name, "", "", 1, 0).length)
      throw Error("Restore the verified stopped backup instead.");
    app.delete(app.findCollectionByNameOrId(name));
  },
);
