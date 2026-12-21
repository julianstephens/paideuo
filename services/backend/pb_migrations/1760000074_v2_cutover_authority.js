// Persisted activation is separate from immutable publication snapshots.
// No user-facing collection route may create or mutate this record.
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
        name: "paideuo_v2_cutover_authority",
        fields: [
          relation("owner", "paideuo_users"),
          relation("program", "paideuo_programs"),
          { type: "text", name: "publication_fingerprint", required: true, max: 64 },
          { type: "text", name: "semantic_hash", required: true, max: 64 },
          { type: "number", name: "published_count", required: true, min: 1, onlyInt: true },
          { type: "number", name: "legacy_count", required: true, min: 1, onlyInt: true },
          { type: "text", name: "activated_at", required: true, max: 40 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_cutover_program ON paideuo_v2_cutover_authority (program)",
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
    const collection = app.findCollectionByNameOrId("paideuo_v2_cutover_authority");
    if (app.findRecordsByFilter(collection.name, "", "", 1, 0).length)
      throw Error("Restore the stopped pre-cutover database instead.");
    app.delete(collection);
  },
);
