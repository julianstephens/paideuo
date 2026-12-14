const fields = [
  ["paideuo_session_prescriptions", "json826407120"],
  ["paideuo_session_templates", "json826407121"],
];
migrate(
  (app) => {
    for (const [name, id] of fields) {
      const collection = app.findCollectionByNameOrId(name);
      collection.fields.add(new JSONField({ id, name: "required_measurements", maxSize: 512 }));
      app.save(collection);
    }
  },
  (app) => {
    for (const [name] of fields) {
      const collection = app.findCollectionByNameOrId(name);
      collection.fields.removeByName("required_measurements");
      app.save(collection);
    }
  },
);
