// Correction evidence is separate from immutable execution receipts.
migrate(
  (app) => {
    const name = "paideuo_v2_component_corrections";
    const relation = (name, collection) => ({
      type: "relation",
      name,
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
          relation("receipt", "paideuo_v2_execution_results"),
          { type: "number", name: "version", required: true, onlyInt: true, min: 1 },
          { type: "text", name: "previous_hash", required: true, max: 64 },
          { type: "text", name: "content_hash", required: true, max: 64 },
          { type: "json", name: "payload", required: true, maxSize: 2097152 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_component_correction_version ON " +
            name +
            " (receipt, version)",
          "CREATE INDEX idx_v2_component_correction_program ON " + name + " (program)",
        ],
      }),
    );
    for (const action of ["update", "delete"])
      app
        .db()
        .newQuery(
          "CREATE TRIGGER pmv2_component_correction_" +
            action +
            " BEFORE " +
            action +
            " ON " +
            name +
            " BEGIN SELECT RAISE(ABORT, 'Component correction is immutable'); END",
        )
        .execute();
  },
  (app) => {
    const name = "paideuo_v2_component_corrections";
    if (app.findRecordsByFilter(name, "", "", 1, 0).length)
      throw Error("Restore the verified stopped backup instead.");
    app.delete(app.findCollectionByNameOrId(name));
  },
);
