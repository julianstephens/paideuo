migrate(
  (app) => require(__hooks + "/measurement-collections.js").createMeasurementCollections(app),
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const definitions = new Collection({
      type: "base",
      name: "paideuo_measurement_definitions",
      fields: [
        { type: "text", name: "protocol_key", required: true, max: 64 },
        { type: "number", name: "version", required: true, min: 1, onlyInt: true },
        { type: "json", name: "protocol", required: true, maxSize: 16384 },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_paideuo_measurement_version ON paideuo_measurement_definitions (protocol_key, version)",
      ],
    });
    app.save(definitions);

    app.save(
      new Collection({
        type: "base",
        name: "paideuo_measurement_attempts",
        fields: [
          {
            type: "relation",
            name: "owner",
            collectionId: users.id,
            required: true,
            maxSelect: 1,
            cascadeDelete: true,
          },
          { type: "text", name: "protocol_key", required: true, max: 64 },
          { type: "number", name: "version", required: true, min: 1, onlyInt: true },
          { type: "text", name: "submission_id", required: true, max: 64 },
          { type: "text", name: "date", required: true, max: 10 },
          { type: "number", name: "recorded_at", required: true, onlyInt: true },
          { type: "json", name: "actual_values", maxSize: 16384 },
          { type: "text", name: "notes", max: 10000 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_paideuo_measurement_submission ON paideuo_measurement_attempts (owner, submission_id)",
          "CREATE INDEX idx_paideuo_measurement_history ON paideuo_measurement_attempts (owner, protocol_key, date DESC, recorded_at DESC, id DESC)",
        ],
      }),
    );

    app.save(
      new Record(definitions, {
        protocol_key: "max-hang-20mm-two-hands",
        version: 1,
        protocol: {
          title: "Max hang",
          setup: [
            { label: "Edge", value: "20 mm edge" },
            { label: "Hands", value: "Two hands" },
          ],
          fields: [
            {
              key: "addedLoadKg",
              label: "Added load",
              type: "decimal",
              unit: "kg",
              required: true,
            },
            {
              key: "hangTimeSeconds",
              label: "Hang time",
              type: "decimal",
              unit: "sec",
              required: true,
              exclusiveMinimum: 0,
            },
            {
              key: "rpe",
              label: "Effort (RPE)",
              type: "decimal",
              unit: "/ 10",
              required: false,
              minimum: 1,
              maximum: 10,
            },
          ],
        },
      }),
    );
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId("paideuo_measurement_attempts"));
    app.delete(app.findCollectionByNameOrId("paideuo_measurement_definitions"));
  },
);
