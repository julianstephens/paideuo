migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    app.save(
      new Collection({
        name: "paideuo_routines",
        type: "base",
        indexes: ["CREATE INDEX idx_routines_owner_name ON paideuo_routines (owner, name)"],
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
          { type: "json", name: "components", required: true, maxSize: 2000000 },
        ],
      }),
    );
    const components = app.findCollectionByNameOrId("paideuo_training_components");
    components.fields.add(new JSONField({ name: "routine" }));
    app.save(components);
  },
  (app) => {
    const components = app.findCollectionByNameOrId("paideuo_training_components");
    components.fields.removeByName("routine");
    app.save(components);
    app.delete(app.findCollectionByNameOrId("paideuo_routines"));
  },
);
