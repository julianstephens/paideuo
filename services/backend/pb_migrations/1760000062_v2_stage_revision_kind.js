// #135: "stage" is a distinct audit operation, not publication.
migrate(
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_v2_revisions");
    const kind = collection.fields.getByName("kind");
    if (!kind.values.includes("stage")) kind.values.push("stage");
    app.save(collection);
  },
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_v2_revisions");
    const kind = collection.fields.getByName("kind");
    kind.values = kind.values.filter((x) => x !== "stage");
    app.save(collection);
  },
);
