// V2 records bind to immutable result evidence rather than a synthetic V1 session.
migrate(
  (app) => {
    const name = "paideuo_v2_health_connect_recordings";
    const relation = (field, collection) => ({
      type: "relation",
      name: field,
      collectionId: app.findCollectionByNameOrId(collection).id,
      required: true,
      maxSelect: 1,
      cascadeDelete: true,
    });
    app.save(
      new Collection({
        type: "base",
        name,
        fields: [
          relation("owner", "paideuo_users"),
          relation("program", "paideuo_programs"),
          { type: "text", name: "execution_key", required: true, max: 120 },
          { type: "text", name: "snapshot_hash", required: true, max: 64 },
          { type: "json", name: "recording", required: true, maxSize: 4194304 },
          { type: "text", name: "content_hash", required: true, max: 64 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_health_recording ON " +
            name +
            " (owner, program, execution_key)",
        ],
      }),
    );
  },
  (app) => {
    const name = "paideuo_v2_health_connect_recordings";
    if (app.findRecordsByFilter(name, "", "id", 1, 0).length)
      throw Error("V2 heart-rate recordings exist; restore a verified backup instead.");
    app.delete(app.findCollectionByNameOrId(name));
  },
);
