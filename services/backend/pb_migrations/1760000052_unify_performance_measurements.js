// Remove superseded, unreleased Android measurement collections from existing dev databases.
// No migration of measurements is required: Android was never released.
migrate(
  (app) => {
    const names = new Set(app.findAllCollections().map((collection) => collection.name));
    for (const name of ["paideuo_measurement_attempts", "paideuo_measurement_definitions"]) {
      if (names.has(name)) app.delete(app.findCollectionByNameOrId(name));
    }
  },
  () => {
    // The old schema is intentionally retired. Do not restore obsolete collections.
  },
);
