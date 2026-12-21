// Additive selection history; initial authority remains the immutable V1 fence.
// Version 2+ selection is deliberately unsupported until revision/offline reconciliation.
migrate(
  (app) => {
    const authorityTable = "paideuo_v2_native_authority",
      receiptTable = "paideuo_v2_activation_receipts";
    const name = "paideuo_v2_publication_selections";
    const relation = (field, collection) => ({
      type: "relation",
      name: field,
      collectionId: app.findCollectionByNameOrId(collection).id,
      required: true,
      maxSelect: 1,
    });
    const text = (field, max, required = true) => ({ type: "text", name: field, max, required });
    app.save(
      new Collection({
        type: "base",
        name,
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          relation("owner", "paideuo_users"),
          relation("program", "paideuo_programs"),
          relation("authority", authorityTable),
          relation("publication_receipt", "paideuo_v2_revisions"),
          { type: "number", name: "version", required: true, min: 1, onlyInt: true },
          text("previous_selection", 15, false),
          text("operation_id", 120),
          text("request_hash", 64),
          text("basis_hash", 64),
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_v2_selection_version ON " + name + " (program, version)",
          "CREATE UNIQUE INDEX idx_v2_selection_operation ON " + name + " (program, operation_id)",
        ],
      }),
    );
    // Backfill only already selected native authorities. No migrated marker,
    // seal, execution, result or existing activation receipt is edited.
    const all = (table) => app.findRecordsByFilter(table, "", "id", 0, 0);
    const authorities = all(authorityTable),
      receipts = all(receiptTable);
    if (authorities.length !== receipts.length)
      throw Error("Native V2 initial selection requires reconciliation.");
    const used = new Set();
    for (const authority of authorities) {
      const receipt = receipts.find((row) => row.id === authority.getString("activation_receipt"));
      if (
        !receipt ||
        used.has(receipt.id) ||
        authority.getInt("version") !== 1 ||
        receipt.getInt("authority_version") !== 1 ||
        ["owner", "program", "publication_receipt", "basis_hash"].some(
          (field) => authority.getString(field) !== receipt.getString(field),
        )
      )
        throw Error("Native V2 initial selection requires reconciliation.");
      used.add(receipt.id);
      app.save(
        new Record(app.findCollectionByNameOrId(name), {
          owner: authority.getString("owner"),
          program: authority.getString("program"),
          authority: authority.id,
          publication_receipt: authority.getString("publication_receipt"),
          version: 1,
          previous_selection: "",
          operation_id: receipt.getString("operation_id"),
          request_hash: receipt.getString("request_hash"),
          basis_hash: authority.getString("basis_hash"),
        }),
      );
    }
    for (const action of ["UPDATE", "DELETE"])
      app
        .db()
        .newQuery(
          "CREATE TRIGGER pmv2_selection_" +
            action.toLowerCase() +
            " BEFORE " +
            action +
            " ON " +
            name +
            " BEGIN SELECT RAISE(ABORT, 'Native V2 publication selection is immutable'); END",
        )
        .execute();
  },
  (app) => {
    const name = "paideuo_v2_publication_selections";
    if (app.findRecordsByFilter(name, "", "id", 1, 0).length)
      throw Error(
        "Native V2 publication selection history exists; restore a verified stopped backup instead.",
      );
    for (const action of ["update", "delete"])
      app
        .db()
        .newQuery("DROP TRIGGER pmv2_selection_" + action)
        .execute();
    app.delete(app.findCollectionByNameOrId(name));
  },
);
