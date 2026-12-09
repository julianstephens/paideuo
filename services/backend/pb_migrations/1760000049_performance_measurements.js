migrate(
  (app) => require(__hooks + "/measurement-collections.js").createMeasurementCollections(app),
  (app) => {
    app.delete(app.findCollectionByNameOrId("paideuo_measurement_attempts"));
    app.delete(app.findCollectionByNameOrId("paideuo_measurement_definitions"));
  },
);
