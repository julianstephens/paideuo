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
    app.db().newQuery("CREATE TRIGGER pmv2_structural_draft_update BEFORE UPDATE ON " + name +
      " BEGIN SELECT RAISE(ABORT, 'Structural revision draft is immutable'); END").execute();
    // The lifecycle service may delete a completely unpublished program,
    // after deleting its authoring receipts. Never delete a draft referenced
    // by a surviving revision or by staged/published/native evidence.
    const protectedBy = ["paideuo_v2_revisions", "paideuo_v2_execution_staging",
      "paideuo_v2_execution_reservations", "paideuo_v2_published_executions",
      "paideuo_v2_native_authority", "paideuo_v2_cutover_authority", "paideuo_v2_publication_selections"];
    app.db().newQuery("CREATE TRIGGER pmv2_structural_draft_delete BEFORE DELETE ON " + name +
      " WHEN NOT EXISTS (SELECT 1 FROM paideuo_programs WHERE id = OLD.program AND status = 'draft') OR " +
      protectedBy.map((table) => "EXISTS (SELECT 1 FROM " + table + " WHERE program = OLD.program)").join(" OR ") +
      " BEGIN SELECT RAISE(ABORT, 'Structural revision draft is immutable'); END").execute();
  },
  (app) => {
    const name = "paideuo_v2_structural_revision_drafts";
    if (app.findRecordsByFilter(name, "", "", 1, 0).length)
      throw Error("Restore the verified stopped backup instead.");
    app.delete(app.findCollectionByNameOrId(name));
  },
);
