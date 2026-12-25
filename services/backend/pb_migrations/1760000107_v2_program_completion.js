// Completion is a separate immutable lifecycle receipt. Never update a fenced
// native program or its selected publication to change presentation status.
migrate(
  (app) => {
    const relation = (name, collection) => ({
      type: "relation",
      name,
      collectionId: app.findCollectionByNameOrId(collection).id,
      required: true,
      maxSelect: 1,
    });
    const table = "paideuo_v2_program_completions";
    app.save(
      new Collection({
        type: "base",
        name: table,
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          relation("owner", "paideuo_users"),
          relation("program", "paideuo_programs"),
          { type: "number", name: "authority_version", required: true, min: 1, onlyInt: true },
          { type: "text", name: "basis_hash", required: true, max: 64 },
          { type: "autodate", name: "created", onCreate: true, onUpdate: false },
        ],
        indexes: ["CREATE UNIQUE INDEX idx_v2_program_completion ON " + table + " (program)"],
      }),
    );
    for (const action of ["UPDATE", "DELETE"])
      app
        .db()
        .newQuery(
          "CREATE TRIGGER pmv2_completion_" +
            action.toLowerCase() +
            " BEFORE " +
            action +
            " ON " +
            table +
            " BEGIN SELECT RAISE(ABORT, 'Native completion receipt is immutable'); END",
        )
        .execute();
  },
  (app) => {
    const table = "paideuo_v2_program_completions";
    if (app.findRecordsByFilter(table, "", "id", 1, 0).length)
      throw Error("Native program completion receipts exist; restore a verified backup instead.");
    for (const action of ["update", "delete"])
      app
        .db()
        .newQuery("DROP TRIGGER pmv2_completion_" + action)
        .execute();
    app.delete(app.findCollectionByNameOrId(table));
  },
);
