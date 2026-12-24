// Additive, private immutable draft snapshots. Existing execution/history rows
// are deliberately not migrated or re-keyed.
migrate(
  (app) => {
    const name = "paideuo_v2_structural_revision_drafts";
    const relation = (field, collection) => ({
      type: "relation", name: field, collectionId: app.findCollectionByNameOrId(collection).id,
      required: true, maxSelect: 1,
    });
    app.save(new Collection({
      type: "base", name, listRule: null, viewRule: null, createRule: null,
      updateRule: null, deleteRule: null,
      fields: [
        relation("owner", "paideuo_users"),
        relation("program", "paideuo_programs"),
        { type: "text", name: "operation_id", required: true, max: 120 },
        { type: "text", name: "draft_hash", required: true, max: 64 },
        { type: "json", name: "draft", required: true, maxSize: 1048576 },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_v2_structural_draft_operation ON " + name +
        " (program, operation_id)"],
    }));
    for (const action of ["UPDATE", "DELETE"])
      app.db().newQuery("CREATE TRIGGER pmv2_structural_draft_" + action.toLowerCase() +
        " BEFORE " + action + " ON " + name +
        " BEGIN SELECT RAISE(ABORT, 'Structural revision draft is immutable'); END").execute();
  },
  (app) => {
    const name = "paideuo_v2_structural_revision_drafts";
    if (app.findRecordsByFilter(name, "", "", 1, 0).length)
      throw Error("Restore the verified stopped backup instead.");
    app.delete(app.findCollectionByNameOrId(name));
  },
);
