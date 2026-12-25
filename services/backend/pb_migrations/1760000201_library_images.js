// Independent media ledger: never mutate an authored prescription or its history.
// Text owner/item keys deliberately survive parent deletion for object reclamation.
migrate(
  (app) => {
    const table = "paideuo_library_images";
    app.save(
      new Collection({
        name: table,
        type: "base",
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          { type: "text", name: "owner", required: true, max: 15 },
          {
            type: "select",
            name: "item_kind",
            required: true,
            maxSelect: 1,
            values: ["exercise", "routine", "template", "session"],
          },
          { type: "text", name: "item_id", required: true, max: 120 },
          {
            type: "select",
            name: "state",
            required: true,
            maxSelect: 1,
            values: ["pending", "active", "retired"],
          },
          { type: "json", name: "variants", maxSize: 4096 },
          { type: "autodate", name: "created", onCreate: true },
          { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_library_image_active ON " +
            table +
            " (owner, item_kind, item_id) WHERE state = 'active'",
          "CREATE INDEX idx_library_image_owner ON " + table + " (owner, state)",
          "CREATE INDEX idx_library_image_cleanup ON " + table + " (state, updated, id)",
        ],
      }),
    );
  },
  (app) => {
    const table = "paideuo_library_images";
    if (app.findRecordsByFilter(table, "", "id", 1, 0).length)
      throw Error(
        "Library media ledger is not empty; reclaim objects before removing the collection.",
      );
    app.delete(app.findCollectionByNameOrId(table));
  },
);
