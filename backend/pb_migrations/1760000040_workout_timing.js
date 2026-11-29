migrate(
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_session_completions");
    collection.fields.add(new JSONField({ name: "timing", maxSize: 262144 }));
    app.save(collection);
  },
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_session_completions");
    collection.fields.removeByName("timing");
    app.save(collection);
  },
);
