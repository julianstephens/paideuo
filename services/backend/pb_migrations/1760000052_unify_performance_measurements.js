/*
 * One-way, non-destructive reconciliation of MOB-08 measurements with PLAN-MEAS-01.
 * Do not delete legacy collections in this migration: rollback, auditing and
 * pre-migration mobile clients still depend on their original records.
 */
migrate(
  (app) => {
    const names = new Set(app.findAllCollections().map((item) => item.name));
    if (!names.has("paideuo_measurement_attempts") ||
        !names.has("paideuo_measurement_definitions") ||
        !names.has("paideuo_performance_records") ||
        !names.has("paideuo_performance_definitions")) {
      throw new Error("Both performance measurement schemas must exist before the legacy backfill.");
    }

    const legacyDefs = app.findRecordsByFilter("paideuo_measurement_definitions", "", "protocol_key,version", 0, 0);
    const legacyRecords = app.findRecordsByFilter("paideuo_measurement_attempts", "", "recorded_at,id", 0, 0);
    const newDefCol = app.findCollectionByNameOrId("paideuo_performance_definitions");
    const newRecCol = app.findCollectionByNameOrId("paideuo_performance_records");
    const currentMaxHang = app.findRecordsByFilter(
      "paideuo_performance_definitions",
      "source = 'system' && slug = 'max_hang_20mm_two_hands' && version = 1",
      "", 1, 0,
    )[0];
    if (!currentMaxHang) throw new Error("The canonical Max Hang seed is missing.");

    const json = (record, field) => {
      const value = record.getString(field);
      return value ? JSON.parse(value) : {};
    };
    const legacyKey = (key, version) => key + "::" + version;
    const defs = new Map(legacyDefs.map((item) => [
      legacyKey(item.getString("protocol_key"), item.getInt("version")),
      json(item, "protocol"),
    ]));
    const defCache = new Map();

    const canonicalSnapshot = (record) => ({
      id: record.id,
      slug: record.getString("slug"),
      version: record.getInt("version"),
      name: record.getString("name"),
      description: record.getString("description"),
      instructions: record.getString("instructions"),
      category: record.getString("category"),
      source: record.getString("source"),
      ownerId: record.getString("owner") || null,
      status: record.getString("status"),
      sortOrder: record.getInt("sort_order") || null,
      fields: json(record, "fields"),
      comparison: record.getString("comparison") ? json(record, "comparison") : null,
      created: record.getString("created"),
      updated: record.getString("updated"),
    });

    const convertedFields = (protocol) => (protocol.fields ?? []).map((field) => {
      const choices = field.type === "choice"
        ? { choices: (field.choices ?? []).map((item) => item.value) } : {};
      const type = field.type === "choice" ? "enum" : "number";
      const unit = field.unit === "sec" ? "s" : field.unit;
      const supported = ["kg", "lb", "s", "min", "m", "km", "mi", "cm", "mm", "bpm", "W", "rpm", "kcal", "%"];
      return {
        key: field.key,
        label: field.label,
        type,
        required: Boolean(field.required),
        ...(type === "number" && supported.includes(unit) ? { unit } : {}),
        ...(type === "number" && Number.isFinite(field.minimum) ? { min: field.minimum } : {}),
        ...(type === "number" && Number.isFinite(field.maximum) ? { max: field.maximum } : {}),
        ...choices,
      };
    });

    const slugFor = (key) => {
      const encoded = key.toLowerCase().replace(/_/g, "_5f").replace(/-/g, "_2d");
      return "legacy_" + encoded.slice(0, 90);
    };

    const legacyDefinition = (key, version, protocol) => {
      const cacheKey = legacyKey(key, version);
      if (defCache.has(cacheKey)) return defCache.get(cacheKey);
      const slug = slugFor(key);
      let target = app.findRecordsByFilter(
        "paideuo_performance_definitions",
        "source = 'system' && slug = {:slug} && version = {:version}",
        "", 1, 0, { slug, version },
      )[0];
      if (!target) {
        target = new Record(newDefCol, {
          slug, version,
          name: key === "max-hang-20mm-two-hands" ? "Legacy Max hang" : protocol.title,
          description: "Migrated from the Android measurement catalog. Original protocol: " + key,
          instructions: (protocol.setup ?? []).map((item) => item.label + ": " + item.value).join("; "),
          category: key.includes("hang") ? "climbing" : "other",
          source: "system",
          status: "published",
          sort_order: 100,
          fields: JSON.stringify(convertedFields(protocol)),
        });
        app.save(target);
      }
      defCache.set(cacheKey, target);
      return target;
    };

    // Carry forward user-visible legacy protocols even when nobody has logged an attempt.
    // The old catalog was globally authored, so these remain system definitions until
    // athletes choose to clone or replace them through Plan.
    for (const item of legacyDefs) {
      const key = item.getString("protocol_key");
      const version = item.getInt("version");
      if (key !== "max-hang-20mm-two-hands" || version !== 1)
        legacyDefinition(key, version, json(item, "protocol"));
    }

    for (const attempt of legacyRecords) {
      // Preserve original IDs across collections to make repeated backfills idempotent.
      const duplicates = app.findRecordsByFilter(
        "paideuo_performance_records", "id = {:id}", "", 1, 0, { id: attempt.id },
      );
      if (duplicates.length) {
        if (duplicates[0].getString("owner") !== attempt.getString("owner"))
          throw new Error("Legacy measurement ID collision for " + attempt.id);
        continue;
      }

      const key = attempt.getString("protocol_key");
      const version = attempt.getInt("version");
      const protocol = defs.get(legacyKey(key, version));
      if (!protocol) throw new Error("Missing legacy protocol " + key + " v" + version);
      const original = json(attempt, "actual_values");
      let values = original;
      let definition;
      const isMaxHang = key === "max-hang-20mm-two-hands" && version === 1;
      const hangTime = original.hangTimeSeconds;
      const addedLoad = original.addedLoadKg;
      const compatible = isMaxHang && Number.isInteger(hangTime) && hangTime >= 1 &&
        hangTime <= 300 && Number.isFinite(addedLoad) && addedLoad >= -200 &&
        addedLoad <= 200 && (original.rpe == null ||
          (Number.isFinite(original.rpe) && original.rpe >= 1 && original.rpe <= 10));
      if (compatible) {
        definition = currentMaxHang;
        values = {
          addedLoad,
          hangDuration: hangTime,
          ...(original.rpe != null ? { rpe: original.rpe } : {}),
        };
      } else {
        // Preserve fractional durations or otherwise incompatible legacy data without rounding.
        definition = legacyDefinition(key, version, protocol);
      }

      const timestamp = attempt.getInt("recorded_at");
      if (!Number.isFinite(timestamp) || timestamp < 0)
        throw new Error("Invalid legacy measurement timestamp for " + attempt.id);
      const recordedAt = new Date(timestamp).toISOString();
      const snapshot = canonicalSnapshot(definition);
      const record = new Record(newRecCol, {
        id: attempt.id,
        owner: attempt.getString("owner"),
        definition_id: definition.id,
        definition_version: definition.getInt("version"),
        definition_snapshot: JSON.stringify(snapshot),
        recorded_at: recordedAt,
        local_date: attempt.getString("date"),
        notes: attempt.getString("notes"),
        values: JSON.stringify(values),
        revision: 1,
      });
      app.save(record);
    }
  },
  () => {
    // Non-destructive migration: neither original nor copied records are deleted on rollback.
  },
);
