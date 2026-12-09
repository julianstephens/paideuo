migrate(
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_workout_component_results");
    collection.fields.add(
      new JSONField({ id: "json480048sets", name: "strength_sets", maxSize: 2097152 }),
    );
    app.save(collection);
  },
  (app) => {
    const collection = app.findCollectionByNameOrId("paideuo_workout_component_results");
    collection.fields.removeByName("strength_sets");
    app.save(collection);
  },
);
