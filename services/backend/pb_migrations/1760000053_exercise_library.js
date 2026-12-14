migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    app.save(
      new Collection({
        name: "paideuo_exercises",
        type: "base",
        indexes: ["CREATE INDEX idx_exercises_owner_name ON paideuo_exercises (owner, name)"],
        fields: [
          {
            type: "relation",
            name: "owner",
            collectionId: users.id,
            required: true,
            maxSelect: 1,
            cascadeDelete: true,
          },
          { type: "text", name: "name", required: true, max: 200 },
          { type: "bool", name: "is_loaded" },
          {
            type: "select",
            name: "equipment",
            values: ["barbell", "dumbbell", "kettlebell", "exercise band"],
            maxSelect: 1,
          },
          { type: "text", name: "instructions", max: 10000 },
        ],
      }),
    );
    const components = app.findCollectionByNameOrId("paideuo_training_components");
    components.fields.add(new TextField({ name: "exercise_id", max: 15 }));
    app.save(components);
  },
  (app) => {
    const components = app.findCollectionByNameOrId("paideuo_training_components");
    components.fields.removeByName("exercise_id");
    app.save(components);
    app.delete(app.findCollectionByNameOrId("paideuo_exercises"));
  },
);
