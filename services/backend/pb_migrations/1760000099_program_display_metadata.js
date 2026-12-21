// Mutable presentation details are separate from immutable runtime records.
migrate(
  (app) => {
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
        name: "paideuo_program_display_metadata",
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          relation("owner", "paideuo_users"),
          relation("program", "paideuo_programs"),
          { type: "text", name: "name", required: true, max: 200 },
          { type: "text", name: "objective", max: 10000 },
          { type: "text", name: "description", max: 10000 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_program_display_metadata_program ON paideuo_program_display_metadata (program)",
        ],
      }),
    );
  },
  (app) => {
    const name = "paideuo_program_display_metadata";
    if (app.findRecordsByFilter(name, "", "id", 1, 0).length)
      throw Error("Preserve saved program display metadata before rolling back.");
    app.delete(app.findCollectionByNameOrId(name));
  },
);
