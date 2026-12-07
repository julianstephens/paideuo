/// <reference path="../pb_data/types.d.ts" />

migrate(
  (app) => {
    for (const name of ["paideuo_session_prescriptions", "paideuo_session_templates"]) {
      const collection = app.findCollectionByNameOrId(name);
      collection.fields.add(new BoolField({ name: "optional" }));
      app.save(collection);
    }
  },
  (app) => {
    for (const name of ["paideuo_session_prescriptions", "paideuo_session_templates"]) {
      const collection = app.findCollectionByNameOrId(name);
      collection.fields.removeByName("optional");
      app.save(collection);
    }
  },
);
