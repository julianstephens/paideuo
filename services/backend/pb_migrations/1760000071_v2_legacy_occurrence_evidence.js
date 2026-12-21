// Non-authorizing legacy occurrence evidence. No rows are created on normal migration.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    app.save(
      new Collection({
        type: "base",
        name: "paideuo_v2_legacy_occurrence_evidence",
        fields: [
          { type: "relation", name: "owner", collectionId: users.id, required: true, maxSelect: 1 },
          {
            type: "relation",
            name: "program",
            collectionId: programs.id,
            required: true,
            maxSelect: 1,
          },
          { type: "text", name: "legacy_session_id", required: true, max: 15 },
          { type: "text", name: "ledger_hash", required: true, max: 64 },
          { type: "json", name: "payload", required: true, maxSize: 1024 * 1024 },
          { type: "autodate", name: "created", onCreate: true },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_legacy_occurrence ON paideuo_v2_legacy_occurrence_evidence (legacy_session_id)",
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
    const collection = app.findCollectionByNameOrId("paideuo_v2_legacy_occurrence_evidence");
    if (app.findRecordsByFilter(collection.name, "", "", 1, 0).length)
      throw Error("Legacy migration evidence is not empty; discard the rehearsal copy instead.");
    app.delete(collection);
  },
);
