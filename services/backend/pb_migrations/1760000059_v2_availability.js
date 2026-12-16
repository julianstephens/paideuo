// #134: Program-owned availability, independent of cycle-relative training.
// Additive only; no V1 migration or published schedule mutation.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    const collection = new Collection({
      type: "base",
      name: "paideuo_v2_availability",
      fields: [
        { type: "relation", name: "owner", collectionId: users.id, required: true, maxSelect: 1 },
        {
          type: "relation",
          name: "program",
          collectionId: programs.id,
          required: true,
          maxSelect: 1,
        },
        { type: "json", name: "spec", required: true, maxSize: 1024 * 1024 },
        { type: "number", name: "revision", required: true, min: 1, onlyInt: true },
        { type: "text", name: "operation_id", required: true, max: 120 },
        { type: "text", name: "request_hash", required: true, max: 64 },
        { type: "autodate", name: "created", onCreate: true },
        { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_v2_availability_program ON paideuo_v2_availability (program)",
      ],
      listRule: '@request.auth.id != "" && owner = @request.auth.id',
      viewRule: '@request.auth.id != "" && owner = @request.auth.id',
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
    app.save(collection);
  },
  (app) => app.delete(app.findCollectionByNameOrId("paideuo_v2_availability")),
);
