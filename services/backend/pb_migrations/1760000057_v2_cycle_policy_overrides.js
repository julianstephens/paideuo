// Explicit cycle policy override. Missing/null means inherit from the nearest
// enclosing cycle, then the program default. No existing V2 drafts are rewritten.
migrate(
  (app) => {
    const cycles = app.findCollectionByNameOrId("paideuo_v2_cycles");
    cycles.fields.add(
      new JSONField({
        id: "json826407122",
        name: "policy_overrides",
        maxSize: 16384,
      }),
    );
    app.save(cycles);
  },
  (app) => {
    const cycles = app.findCollectionByNameOrId("paideuo_v2_cycles");
    cycles.fields.removeByName("policy_overrides");
    app.save(cycles);
  },
);
