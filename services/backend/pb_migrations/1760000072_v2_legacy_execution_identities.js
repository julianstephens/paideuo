// Offline-only identity claims. A legacy claim occupies the original session ID
// without creating staging, a reservation, publication, or completion rights.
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
        name: "paideuo_v2_legacy_execution_identities",
        fields: [
          relation("owner", "paideuo_users"),
          relation("program", "paideuo_programs"),
          relation("legacy_session", "paideuo_scheduled_sessions"),
          relation("archive", "paideuo_v2_legacy_occurrence_evidence"),
          { type: "text", name: "ledger_hash", required: true, max: 64 },
          { type: "text", name: "source_hash", required: true, max: 64 },
          {
            type: "select",
            name: "disposition",
            required: true,
            maxSelect: 1,
            values: ["planned", "completed", "skipped", "deleted"],
          },
          { type: "json", name: "payload", required: true, maxSize: 1024 * 1024 },
          { type: "autodate", name: "created", onCreate: true },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_legacy_identity_session ON paideuo_v2_legacy_execution_identities (legacy_session)",
          "CREATE UNIQUE INDEX idx_v2_legacy_identity_archive ON paideuo_v2_legacy_execution_identities (archive)",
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
    const collection = app.findCollectionByNameOrId("paideuo_v2_legacy_execution_identities");
    if (app.findRecordsByFilter(collection.name, "", "", 1, 0).length)
      throw Error(
        "Legacy execution identity claims are not empty; discard the rehearsal copy instead.",
      );
    app.delete(collection);
  },
);
