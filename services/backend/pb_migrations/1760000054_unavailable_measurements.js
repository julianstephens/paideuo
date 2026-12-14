migrate(
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_session_completions");
    collection.fields.add(
      new JSONField({ id: "json826407119", name: "unavailable_measurements", maxSize: 262144 }),
    );
    app.save(collection);
  },
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_session_completions");
    collection.fields.removeByName("unavailable_measurements");
    app.save(collection);
  },
);
