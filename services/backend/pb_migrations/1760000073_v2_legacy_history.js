// Private migration history index; the source records remain in V1.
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
        name: "paideuo_v2_legacy_history",
        fields: [
          relation("owner", "paideuo_users"),
          relation("program", "paideuo_programs"),
          relation("claim", "paideuo_v2_legacy_execution_identities"),
          { type: "text", name: "ledger_hash", required: true, max: 64 },
          { type: "text", name: "publication_hash", required: true, max: 64 },
          { type: "text", name: "payload_hash", required: true, max: 64 },
          { type: "json", name: "payload", required: true, maxSize: 1024 * 1024 },
          { type: "autodate", name: "created", onCreate: true },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_legacy_history_claim ON paideuo_v2_legacy_history (claim)",
        ],
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
      }),
    );
  },
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_v2_legacy_history");
    if (app.findRecordsByFilter(collection.name, "", "", 1, 0).length)
      throw Error("Legacy history is not empty; discard the rehearsal copy instead.");
    app.delete(collection);
  },
);
