migrate(
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_session_completions");
    collection.fields.add(
      new JSONField({ id: "json1200203exec", name: "component_executions", maxSize: 2097152 }),
    );
    app.save(collection);
  },
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_session_completions");
    collection.fields.removeByName("component_executions");
    app.save(collection);
  },
);
