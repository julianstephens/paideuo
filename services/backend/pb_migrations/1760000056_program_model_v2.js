// PMV2-02 (#125): additive, owner-scoped V2 persistence. No V1 backfill or
// destructive changes occur in this migration. Cutover requires an audited,
// backed-up conversion after the V2 consumers and scheduler exist.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    const sessions = app.findCollectionByNameOrId("paideuo_scheduled_sessions");

    const relation = (name, collection, required = false) => ({
      type: "relation",
      name,
      collectionId: collection.id,
      required,
      maxSelect: 1,
    });
    const text = (name, max = 200, required = false) => ({
      type: "text",
      name,
      max,
      required,
    });
    const number = (name, min = 0, required = true) => ({
      type: "number",
      name,
      min,
      required,
      onlyInt: true,
    });
    const select = (name, values) => ({
      type: "select",
      name,
      values,
      maxSelect: 1,
      required: true,
    });
    const json = (name, required = false) => ({
      type: "json",
      name,
      maxSize: 1024 * 1024,
      required,
    });
    const timestamps = () => [
      { type: "autodate", name: "created", onCreate: true },
      { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
    ];
    const create = (suffix, fields, indexes = []) => {
      const name = "paideuo_v2_" + suffix;
      const rule = '@request.auth.id != "" && owner = @request.auth.id';
      const collection = new Collection({
        type: "base",
        name,
        fields: [relation("owner", users, true), ...fields, ...timestamps()],
        indexes: indexes.map(
          ([indexName, columns, unique = false]) =>
            "CREATE " +
            (unique ? "UNIQUE " : "") +
            "INDEX idx_v2_" +
            suffix +
            "_" +
            indexName +
            " ON " +
            name +
            " (" +
            columns +
            ")",
        ),
        listRule: rule,
        viewRule: rule,
        // Direct collection mutations are prohibited: relation ownership and
        // graph invariants require program-scoped, validated transactions.
        createRule: null,
        updateRule: null,
        deleteRule: null,
      });
      app.save(collection);
      return collection;
    };

    const cycles = create(
      "cycles",
      [
        relation("program", programs, true),
        text("key", 120, true),
        select("kind", ["macro", "meso", "micro"]),
        number("position", 1),
        number("duration_days", 1),
        number("start_offset_days", 0, false),
        select("boundary_policy", ["fixed", "elastic", "bounded_elastic"]),
        json("boundary_options"),
        json("objectives"),
        number("revision", 1),
      ],
      [
        ["program_key", "program, key", true],
        ["program_position", "program, position"],
      ],
    );
    // A self relation must be added after the collection has been saved.
    cycles.fields.add(
      new RelationField({
        name: "parent",
        collectionId: cycles.id,
        required: false,
        maxSelect: 1,
      }),
    );
    app.save(cycles);

    const instances = create(
      "cycle_instances",
      [
        relation("program", programs, true),
        relation("definition", cycles, true),
        text("instance_key", 120, true),
        number("ordinal", 1),
        number("start_relative_day", 1),
        number("end_relative_day_exclusive", 2),
        number("definition_revision", 1),
      ],
      [
        ["definition_ordinal", "definition, ordinal", true],
        ["program_key", "program, instance_key", true],
      ],
    );
    instances.fields.add(
      new RelationField({
        name: "parent_instance",
        collectionId: instances.id,
        required: false,
        maxSelect: 1,
      }),
    );
    app.save(instances);

    const days = create(
      "relative_days",
      [
        relation("program", programs, true),
        relation("cycle", cycles, true),
        number("day_index", 1),
        select("day_kind", ["training", "rest", "mixed"]),
        { type: "bool", name: "protected_rest" },
        json("recovery_assignment"),
        json("prescriptions"),
      ],
      [["cycle_day", "cycle, day_index", true]],
    );

    const tracks = create(
      "tracks",
      [
        relation("program", programs, true),
        relation("scope_cycle", cycles),
        text("track_key", 120, true),
        text("name", 200, true),
        select("temporal_basis", ["cycle_relative", "calendar_relative", "absolute_date"]),
        select("range_mode", ["inherit", "explicit"]),
        text("start_local_date", 10),
        text("end_local_date", 10),
        number("priority", 0, false),
        json("recurrence", true),
        json("prescription_rules"),
        json("policy_overrides"),
        json("composition_rule"),
        json("exceptions"),
        number("revision", 1),
      ],
      [
        ["program_key", "program, track_key", true],
        ["program_priority", "program, priority"],
      ],
    );

    const contributions = create(
      "contributions",
      [
        relation("program", programs, true),
        relation("track", tracks, true),
        relation("cycle_instance", instances),
        text("source_rule_key", 120, true),
        number("recurrence_ordinal", 1),
        number("relative_day_index", 0, false),
        text("original_local_date", 10),
        text("planned_local_date", 10),
        text("schedule_timezone", 100),
        json("prescription_snapshot", true),
        number("prescription_version", 1),
        select("state", ["draft", "proposed", "published", "superseded", "deleted"]),
      ],
      [
        ["source_iteration", "track, source_rule_key, recurrence_ordinal", true],
        ["program_date", "program, planned_local_date"],
      ],
    );

    const compositions = create(
      "compositions",
      [
        relation("program", programs, true),
        relation("scheduled_session", sessions),
        text("composition_key", 120, true),
        text("planned_local_date", 10),
        json("host_binding", true),
        select("state", ["draft", "proposed", "published", "superseded"]),
        number("revision", 1),
      ],
      [
        ["program_key", "program, composition_key", true],
        ["session", "scheduled_session", true],
      ],
    );

    create(
      "composition_members",
      [
        relation("program", programs, true),
        relation("composition", compositions, true),
        relation("contribution", contributions, true),
        number("position", 1),
      ],
      [
        ["composition_contribution", "composition, contribution", true],
        ["composition_position", "composition, position", true],
      ],
    );

    create(
      "revisions",
      [
        relation("program", programs, true),
        text("operation_id", 120, true),
        text("request_hash", 64, true),
        select("kind", [
          "publish",
          "reschedule",
          "structure_edit",
          "composition_edit",
          "restore",
          "migration",
        ]),
        json("before_state"),
        json("after_state"),
        json("affected_ids", true),
        text("reason", 1000),
      ],
      [["program_operation", "program, operation_id", true]],
    );
  },
  (app) => {
    // Reverse creation order; this migration never drops the V1 collections.
    for (const suffix of [
      "revisions",
      "composition_members",
      "compositions",
      "contributions",
      "tracks",
      "relative_days",
      "cycle_instances",
      "cycles",
    ]) {
      app.delete(app.findCollectionByNameOrId("paideuo_v2_" + suffix));
    }
  },
);
