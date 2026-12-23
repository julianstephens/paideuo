migrate(
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_v2_revisions");
    const field = collection.fields.getByName("kind");
    if (!field.values.includes("publish_revision")) field.values.push("publish_revision");
    app.save(collection);
  },
  (app) => {
    const revisions = app.findRecordsByFilter(
      "paideuo_v2_revisions",
      'kind = "publish_revision"',
      "id",
      1,
      0,
    );
    if (revisions.length)
      throw Error(
        "Successor publication receipts exist; restore a verified stopped backup instead of reversing this migration.",
      );
    const collection = app.findCollectionByNameOrId("paideuo_v2_revisions");
    const field = collection.fields.getByName("kind");
    field.values = field.values.filter((value) => value !== "publish_revision");
    app.save(collection);
  },
);
