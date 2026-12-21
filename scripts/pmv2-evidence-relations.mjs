// Schema-declared relation coverage for copied PocketBase collections.
// No guessed joins based on field names, titles or dates. Known nutrition
// data.programId is the only additional JSON association checked here.
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const key = (value) => typeof value === "string" && value.length > 0;

export const relationIds = (raw, field) => {
  if (raw == null || raw === "") return [];
  if (typeof raw !== "string") throw Error("invalid_relation_storage");
  if (raw.startsWith("[")) {
    const parsed = JSON.parse(raw);
    if (
      !Array.isArray(parsed) ||
      parsed.some((x) => !key(x)) ||
      new Set(parsed).size !== parsed.length
    )
      throw Error("invalid_relation_storage");
    if (field.maxSelect === 1 && parsed.length > 1) throw Error("invalid_relation_cardinality");
    if (Number.isInteger(field.maxSelect) && field.maxSelect > 0 && parsed.length > field.maxSelect)
      throw Error("invalid_relation_cardinality");
    return parsed;
  }
  if (Number.isInteger(field.maxSelect) && field.maxSelect > 1)
    throw Error("invalid_relation_storage");
  return [raw];
};

export const inspectEvidenceRelations = (db, tables, fieldsOf) => {
  const issues = [],
    coverage = [];
  const issue = (code, table, field, identity) =>
    issues.push({
      code,
      table,
      ...(field ? { field } : {}),
      ...(identity ? { identity } : {}),
    });
  const allTables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => r.name),
  );
  if (!allTables.has("_collections"))
    return {
      verified: false,
      declaredRelationsChecked: 0,
      coverage: [],
      issues: [{ code: "collection_schema_absent" }],
    };
  const metadataFields = fieldsOf(db, "_collections");
  if (!["id", "name", "fields"].every((k) => metadataFields.includes(k)))
    return {
      verified: false,
      declaredRelationsChecked: 0,
      coverage: [],
      issues: [{ code: "collection_schema_fields_missing" }],
    };
  const declarations = db.prepare("SELECT id,name,fields FROM _collections ORDER BY id").all();
  const byId = new Map(declarations.map((r) => [r.id, r]));
  const byName = new Map(declarations.map((r) => [r.name, r]));
  if (byId.size !== declarations.length || byName.size !== declarations.length)
    issues.push({ code: "duplicate_collection_schema_identity" });
  for (const declaration of declarations) {
    if (
      typeof declaration.name === "string" &&
      declaration.name.startsWith("paideuo_") &&
      !allTables.has(declaration.name)
    )
      issue("declared_application_table_missing", declaration.name);
  }
  const targets = new Map();
  let declaredRelationsChecked = 0;
  for (const table of tables) {
    const declaration = byName.get(table);
    if (!declaration) {
      issue("application_collection_schema_missing", table);
      continue;
    }
    let fields;
    try {
      fields = JSON.parse(declaration.fields);
    } catch {
      fields = null;
    }
    if (!Array.isArray(fields)) {
      issue("invalid_collection_fields", table);
      continue;
    }
    const ownFields = fieldsOf(db, table);
    if (!ownFields.includes("id")) {
      issue("relation_source_identity_missing", table);
      continue;
    }
    const relationFields = fields.filter((f) => f?.type === "relation");
    for (const field of relationFields) {
      let checked = 0;
      const foreign = byId.get(field.collectionId);
      if (
        !key(field.name) ||
        !ownFields.includes(field.name) ||
        !foreign ||
        !allTables.has(foreign.name) ||
        !fieldsOf(db, foreign.name).includes("id")
      ) {
        issue("unresolved_relation_schema", table, field.name);
        continue;
      }
      if (!targets.has(foreign.name)) {
        targets.set(
          foreign.name,
          new Set(
            db
              .prepare(`SELECT id FROM ${quote(foreign.name)}`)
              .all()
              .map((r) => r.id),
          ),
        );
      }
      const targetIds = targets.get(foreign.name);
      const records = db.prepare(
        `SELECT id,${quote(field.name)} AS relation_value FROM ${quote(table)} ORDER BY id`,
      );
      for (const row of records.iterate()) {
        let ids;
        try {
          ids = relationIds(row.relation_value, field);
        } catch {
          issue("invalid_declared_relation_value", table, field.name, row.id);
          continue;
        }
        if (field.required === true && !ids.length)
          issue("required_relation_missing", table, field.name, row.id);
        for (const id of ids) {
          checked++;
          if (!targetIds.has(id)) issue("orphaned_declared_relation", table, field.name, row.id);
        }
      }
      declaredRelationsChecked++;
      coverage.push({ table, field: field.name, target: foreign.name, referencesChecked: checked });
    }
  }
  // Unlinked food logs are valid. A present explicit programId must
  // resolve, and must not point across owners.
  const programs = "paideuo_programs";
  const programFields = allTables.has(programs) ? fieldsOf(db, programs) : [];
  const programOwners =
    programFields.includes("id") && programFields.includes("owner")
      ? new Map(
          db
            .prepare(`SELECT id,owner FROM ${programs}`)
            .all()
            .map((r) => [r.id, r.owner]),
        )
      : null;
  for (const table of ["paideuo_nutrition_planned", "paideuo_nutrition_consumed"]) {
    if (!allTables.has(table)) continue;
    const fields = fieldsOf(db, table);
    if (!programOwners || !["id", "owner", "data"].every((k) => fields.includes(k))) {
      issue("nutrition_program_reference_unverifiable", table, "data.programId");
      continue;
    }
    let linked = 0,
      unlinked = 0;
    for (const row of db.prepare(`SELECT id,owner,data FROM ${table} ORDER BY id`).iterate()) {
      let data;
      try {
        data = JSON.parse(row.data);
      } catch {
        data = null;
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        issue("invalid_nutrition_data", table, "data.programId", row.id);
        continue;
      }
      const id = data.programId;
      if (id == null || id === "") {
        unlinked++;
        continue;
      }
      if (!key(id)) {
        issue("invalid_nutrition_program_reference", table, "data.programId", row.id);
        continue;
      }
      linked++;
      if (!programOwners.has(id))
        issue("orphaned_nutrition_program_reference", table, "data.programId", row.id);
      else if (programOwners.get(id) !== row.owner)
        issue("foreign_owner_nutrition_program_reference", table, "data.programId", row.id);
    }
    coverage.push({
      table,
      field: "data.programId",
      target: programs,
      referencesChecked: linked,
      unlinked,
    });
  }
  return { verified: issues.length === 0, declaredRelationsChecked, coverage, issues };
};
