migrate(
  (app) => {
    const collections = new Set(app.findAllCollections().map((collection) => collection.name));

    // Both branches used the same filename for migration 49.
    if (!collections.has("paideuo_measurement_definitions")) {
      require(__hooks + "/measurement-collections.js").createMeasurementCollections(app);
    }
    if (collections.has("paideuo_performance_definitions")) return;

    const users = app.findCollectionByNameOrId("paideuo_users");

    app.save(
      new Collection({
        name: "paideuo_performance_definitions",
        type: "base",
        fields: [
          { type: "text", name: "slug", required: true, max: 100 },
          { type: "number", name: "version", required: true, onlyInt: true, min: 1 },
          { type: "text", name: "name", required: true, max: 200 },
          { type: "text", name: "description", max: 2000 },
          { type: "text", name: "instructions", max: 10000 },
          { type: "text", name: "category", required: true, max: 50 },
          { type: "text", name: "source", required: true, max: 20 },
          {
            type: "relation",
            name: "owner",
            collectionId: users.id,
            maxSelect: 1,
            cascadeDelete: false,
          },
          { type: "text", name: "status", required: true, max: 20 },
          { type: "number", name: "sort_order", onlyInt: true },
          { type: "json", name: "fields", maxSize: 65536 },
          { type: "json", name: "comparison", maxSize: 1024 },
        ],
        indexes: [
          "CREATE INDEX idx_perf_def_owner ON paideuo_performance_definitions (owner) WHERE owner != ''",
          "CREATE INDEX idx_perf_def_status ON paideuo_performance_definitions (status)",
          "CREATE UNIQUE INDEX idx_perf_def_slug_version ON paideuo_performance_definitions (slug, version, owner)",
        ],
      }),
    );

    app.save(
      new Collection({
        name: "paideuo_performance_records",
        type: "base",
        fields: [
          {
            type: "relation",
            name: "owner",
            collectionId: users.id,
            required: true,
            maxSelect: 1,
            cascadeDelete: true,
          },
          { type: "text", name: "definition_id", required: true, max: 15 },
          { type: "number", name: "definition_version", required: true, onlyInt: true, min: 1 },
          { type: "json", name: "definition_snapshot", maxSize: 65536 },
          { type: "text", name: "recorded_at", required: true, max: 50 },
          { type: "text", name: "local_date", max: 10 },
          { type: "text", name: "notes", max: 10000 },
          { type: "json", name: "values", maxSize: 65536 },
          { type: "text", name: "operation_id", max: 36 },
          { type: "text", name: "request_hash", max: 64 },
          { type: "number", name: "revision", onlyInt: true, min: 1 },
        ],
        indexes: [
          "CREATE INDEX idx_perf_rec_owner ON paideuo_performance_records (owner)",
          "CREATE INDEX idx_perf_rec_def ON paideuo_performance_records (owner, definition_id, recorded_at)",
          "CREATE UNIQUE INDEX idx_perf_rec_operation ON paideuo_performance_records (owner, operation_id) WHERE operation_id != ''",
        ],
      }),
    );

    // Seed the system max-hang definition
    const defCol = app.findCollectionByNameOrId("paideuo_performance_definitions");
    const maxHang = new Record(defCol, {
      slug: "max_hang_20mm_two_hands",
      version: 1,
      name: "Max hang",
      description: "Maximum hang test on a 20 mm edge, two hands.",
      instructions:
        "Use a standard 20 mm edge with both hands. Hang until failure or for a target duration. Record added weight (kg, positive) or counterweight assistance (kg, negative). Hang duration is in seconds.",
      category: "climbing",
      source: "system",
      status: "published",
      sort_order: 1,
      fields: JSON.stringify([
        {
          key: "addedLoad",
          label: "Added load",
          type: "number",
          required: true,
          unit: "kg",
          min: -200,
          max: 200,
          step: 0.5,
          help: "Positive for added weight, negative for counterweight assistance.",
        },
        {
          key: "hangDuration",
          label: "Hang duration",
          type: "duration",
          required: true,
          min: 1,
          max: 300,
          help: "Duration in seconds (1–300).",
        },
        {
          key: "rpe",
          label: "RPE",
          type: "number",
          required: false,
          min: 1,
          max: 10,
          step: 1,
          help: "Rate of Perceived Exertion (1–10). Leave blank if not applicable.",
        },
        {
          key: "notes",
          label: "Setup / grip notes",
          type: "text",
          required: false,
          help: "Brief notes on grip position, edge, setup or conditions.",
        },
      ]),
      comparison: JSON.stringify({ metric: "addedLoad", unit: "kg", direction: "higher" }),
    });
    app.save(maxHang);
  },
  () => {
    // Either group of collections may predate this migration. Preserve their data on rollback.
  },
);
