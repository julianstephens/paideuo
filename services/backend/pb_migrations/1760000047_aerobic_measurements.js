const fields = [
  ["paideuo_training_components", "sampling_protocol", 512],
  ["paideuo_session_completions", "aerobic_measurements", 262144],
];

migrate(
  (app) => {
    for (const [name, field, maxSize] of fields) {
      const collection = app.findCollectionByNameOrId(name);
      collection.fields.add(new JSONField({ name: field, maxSize }));
      app.save(collection);
    }
  },
  (app) => {
    for (const [name, field] of fields) {
      const collection = app.findCollectionByNameOrId(name);
      collection.fields.removeByName(field);
      app.save(collection);
    }
  },
);
