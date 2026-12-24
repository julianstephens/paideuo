// Owner-private, append-only planning library. Program-specific placement is
// stored in the existing sealed canonical structural graph, not another ledger.
migrate(
  (app) => {
    for (const kind of ["session_prescriptions", "training_goals", "season_plan_entries", "recovery_protocols"]) {
      const name = "paideuo_v2_" + kind;
      app.save(new Collection({
        type: "base", name, listRule: null, viewRule: null, createRule: null,
        updateRule: null, deleteRule: null,
        fields: [
          { type: "relation", name: "owner", collectionId: app.findCollectionByNameOrId("paideuo_users").id, required: true, maxSelect: 1 },
          { type: "text", name: "entity_key", required: true, max: 120 },
          { type: "number", name: "version", required: true, onlyInt: true, min: 1 },
          { type: "text", name: "operation_id", required: true, max: 120 },
          { type: "text", name: "request_hash", required: true, max: 64 },
          { type: "text", name: "content_hash", required: true, max: 64 },
          { type: "json", name: "payload", required: true, maxSize: 262144 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_" + kind + "_version ON " + name + " (owner, entity_key, version)",
          "CREATE UNIQUE INDEX idx_v2_" + kind + "_operation ON " + name + " (owner, operation_id)",
        ],
      }));
      for (const action of ["UPDATE", "DELETE"])
        app.db().newQuery("CREATE TRIGGER pmv2_" + kind + "_" + action.toLowerCase() +
          " BEFORE " + action + " ON " + name +
          " BEGIN SELECT RAISE(ABORT, 'Planning revision is immutable'); END").execute();
    }
  },
  (app) => {
    const names = ["session_prescriptions", "training_goals", "season_plan_entries", "recovery_protocols"].map((kind) => "paideuo_v2_" + kind);
    for (const name of names)
      if (app.findRecordsByFilter(name, "", "", 1, 0).length)
        throw Error("Restore the verified stopped backup instead.");
    for (const name of names) app.delete(app.findCollectionByNameOrId(name));
  },
);
