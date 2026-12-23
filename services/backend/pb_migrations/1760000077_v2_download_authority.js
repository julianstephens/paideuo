// Append-only device/download authority for exact sealed execution snapshots.
// A download is protected until the device durably releases the unused binding.
migrate(
  (app) => {
    const relation = (name, collection) => ({
      type: "relation",
      name,
      collectionId: app.findCollectionByNameOrId(collection).id,
      required: true,
      maxSelect: 1,
    });
    const text = (name, max) => ({ type: "text", name, required: true, max });
    const collection = new Collection({
      type: "base",
      name: "paideuo_v2_download_authority",
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        relation("owner", "paideuo_users"),
        relation("program", "paideuo_programs"),
        relation("publication", "paideuo_v2_published_executions"),
        text("device_key", 120),
        text("execution_id", 120),
        { type: "number", name: "publication_version", required: true, min: 1, onlyInt: true },
        text("snapshot_hash", 64),
        text("operation_id", 120),
        text("request_hash", 64),
        text("event", 16),
        { type: "number", name: "sequence", required: true, min: 1, onlyInt: true },
        { type: "autodate", name: "created", onCreate: true, onUpdate: false },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_v2_download_authority_operation ON paideuo_v2_download_authority (program,operation_id)",
        "CREATE UNIQUE INDEX idx_v2_download_authority_sequence ON paideuo_v2_download_authority (program,device_key,execution_id,sequence)",
        "CREATE INDEX idx_v2_download_authority_execution ON paideuo_v2_download_authority (owner,program,execution_id,publication_version)",
      ],
    });
    app.save(collection);
    for (const action of ["UPDATE", "DELETE"])
      app
        .db()
        .newQuery(
          "CREATE TRIGGER pmv2_download_authority_" +
            action.toLowerCase() +
            " BEFORE " +
            action +
            " ON paideuo_v2_download_authority" +
            " BEGIN SELECT RAISE(ABORT, 'Native V2 download authority is immutable'); END",
        )
        .execute();
  },
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_v2_download_authority");
    if (app.findRecordsByFilter(collection.name, "", "", 1, 0).length)
      throw Error(
        "Native V2 download authority exists; restore a verified stopped backup instead of reversing this migration.",
      );
    for (const action of ["update", "delete"])
      app
        .db()
        .newQuery("DROP TRIGGER pmv2_download_authority_" + action)
        .execute();
    app.delete(collection);
  },
);
