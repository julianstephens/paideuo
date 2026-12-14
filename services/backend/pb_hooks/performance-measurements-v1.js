/* oxlint-disable import/no-commonjs */
"use strict";

// ── constants ────────────────────────────────────────────────────────────────

const DEF_COLLECTION = "paideuo_performance_definitions";
const REC_COLLECTION = "paideuo_performance_records";

const VALID_CATEGORIES = ["climbing", "strength", "conditioning", "mobility", "other"];
const VALID_FIELD_TYPES = ["number", "duration", "enum", "text"];
const VALID_DIRECTIONS = ["higher", "lower", "none"];
const VALID_UNITS = [
  "kg",
  "lb",
  "s",
  "min",
  "m",
  "km",
  "mi",
  "cm",
  "mm",
  "bpm",
  "W",
  "rpm",
  "kcal",
  "%",
];

const MAX_FIELDS = 20;
const MAX_FIELD_KEY_LEN = 50;
const MAX_LABEL_LEN = 200;
const MAX_CHOICES = 20;
const MAX_CHOICE_LEN = 100;
const MAX_HELP_LEN = 500;
const MAX_UNIT_LEN = 20;
const MAX_NAME_LEN = 200;
const MAX_DESC_LEN = 2000;
const MAX_INSTRUCTIONS_LEN = 10000;
const MAX_NOTES_LEN = 10000;
const MAX_TEXT_VALUE_LEN = 500;
const MAX_RECORDS_PAGE = 100;
const DEFAULT_RECORDS_PAGE = 50;

// ── field-definition validation ───────────────────────────────────────────────

const slugPattern = /^[a-z][a-z0-9_]*$/;
const fieldKeyPattern = /^[a-z][a-zA-Z0-9_]*$/;

const validateFieldDef = (field, index, seen) => {
  if (!field || typeof field !== "object") {
    throw new BadRequestError(`Field ${index + 1}: each field must be an object.`);
  }
  const { key, label, type, required, unit, min, max, step, choices, help } = field;

  if (typeof key !== "string" || !fieldKeyPattern.test(key) || key.length > MAX_FIELD_KEY_LEN) {
    throw new BadRequestError(
      `Field ${index + 1}: key must be an identifier of up to ${MAX_FIELD_KEY_LEN} letters, digits, or underscores, starting with a lowercase letter.`,
    );
  }
  if (seen.has(key)) throw new BadRequestError(`Field key "${key}" is used more than once.`);
  seen.add(key);

  if (typeof label !== "string" || !label.trim() || label.length > MAX_LABEL_LEN) {
    throw new BadRequestError(
      `Field "${key}": label must be a non-empty string up to ${MAX_LABEL_LEN} chars.`,
    );
  }

  if (!VALID_FIELD_TYPES.includes(type)) {
    throw new BadRequestError(
      `Field "${key}": type must be one of ${VALID_FIELD_TYPES.join(", ")}.`,
    );
  }

  if (typeof required !== "boolean") {
    throw new BadRequestError(`Field "${key}": required must be true or false.`);
  }

  if (unit !== undefined && unit !== null) {
    if (typeof unit !== "string" || unit.length > MAX_UNIT_LEN) {
      throw new BadRequestError(
        `Field "${key}": unit must be a string up to ${MAX_UNIT_LEN} chars.`,
      );
    }
    if (!VALID_UNITS.includes(unit)) {
      throw new BadRequestError(`Field "${key}": unit must be one of ${VALID_UNITS.join(", ")}.`);
    }
    if (type !== "number") {
      throw new BadRequestError(`Field "${key}": unit is only valid for number fields.`);
    }
  }

  if (type === "number" || type === "duration") {
    if (min !== undefined && min !== null && !Number.isFinite(min)) {
      throw new BadRequestError(`Field "${key}": min must be a finite number.`);
    }
    if (max !== undefined && max !== null && !Number.isFinite(max)) {
      throw new BadRequestError(`Field "${key}": max must be a finite number.`);
    }
    if (min !== undefined && min !== null && max !== undefined && max !== null && min >= max) {
      throw new BadRequestError(`Field "${key}": min must be less than max.`);
    }
    if (type === "duration") {
      const mn = min !== undefined && min !== null ? min : 1;
      const mx = max !== undefined && max !== null ? max : Infinity;
      if (mn < 1)
        throw new BadRequestError(`Field "${key}": duration min must be at least 1 second.`);
      if (mx < mn) throw new BadRequestError(`Field "${key}": duration max must exceed min.`);
    }
    if (step !== undefined && step !== null) {
      if (!Number.isFinite(step) || step <= 0) {
        throw new BadRequestError(`Field "${key}": step must be a positive number.`);
      }
      if (type !== "number") {
        throw new BadRequestError(`Field "${key}": step is only valid for number fields.`);
      }
    }
    if (choices !== undefined && choices !== null) {
      throw new BadRequestError(`Field "${key}": choices are not valid for ${type} fields.`);
    }
  }

  if (type === "enum") {
    if (!Array.isArray(choices) || choices.length === 0 || choices.length > MAX_CHOICES) {
      throw new BadRequestError(`Field "${key}": enum requires 1–${MAX_CHOICES} choices.`);
    }
    const choiceSeen = new Set();
    for (const choice of choices) {
      if (typeof choice !== "string" || !choice.trim() || choice.length > MAX_CHOICE_LEN) {
        throw new BadRequestError(
          `Field "${key}": each choice must be a non-empty string up to ${MAX_CHOICE_LEN} chars.`,
        );
      }
      if (choiceSeen.has(choice)) {
        throw new BadRequestError(`Field "${key}": duplicate choice "${choice}".`);
      }
      choiceSeen.add(choice);
    }
    if (min !== undefined || max !== undefined || step !== undefined || unit !== undefined) {
      throw new BadRequestError(
        `Field "${key}": min, max, step and unit are not valid for enum fields.`,
      );
    }
  }

  if (type === "text") {
    if (
      min !== undefined ||
      max !== undefined ||
      step !== undefined ||
      choices !== undefined ||
      unit !== undefined
    ) {
      throw new BadRequestError(
        `Field "${key}": min, max, step, choices and unit are not valid for text fields.`,
      );
    }
  }

  if (help !== undefined && help !== null) {
    if (typeof help !== "string" || help.length > MAX_HELP_LEN) {
      throw new BadRequestError(
        `Field "${key}": help must be a string up to ${MAX_HELP_LEN} chars.`,
      );
    }
  }

  return {
    key,
    label: label.trim(),
    type,
    required,
    ...(unit !== undefined && unit !== null ? { unit } : {}),
    ...(min !== undefined && min !== null ? { min } : {}),
    ...(max !== undefined && max !== null ? { max } : {}),
    ...(step !== undefined && step !== null && type === "number" ? { step } : {}),
    ...(choices !== undefined && choices !== null ? { choices } : {}),
    ...(help !== undefined && help !== null ? { help: help.trim() } : {}),
  };
};

const validateComparison = (comparison, fieldKeys) => {
  if (comparison === undefined || comparison === null) return null;
  if (typeof comparison !== "object" || Array.isArray(comparison)) {
    throw new BadRequestError("comparison must be an object or null.");
  }
  const { metric, unit, direction } = comparison;
  if (typeof metric !== "string" || !fieldKeys.has(metric)) {
    throw new BadRequestError(`comparison.metric must reference a defined field key.`);
  }
  if (!VALID_DIRECTIONS.includes(direction)) {
    throw new BadRequestError(
      `comparison.direction must be one of ${VALID_DIRECTIONS.join(", ")}.`,
    );
  }
  if (unit !== undefined && unit !== null) {
    if (typeof unit !== "string" || !VALID_UNITS.includes(unit)) {
      throw new BadRequestError(`comparison.unit must be one of ${VALID_UNITS.join(", ")}.`);
    }
  }
  return {
    metric,
    ...(unit ? { unit } : {}),
    direction,
  };
};

const validateDefinitionBody = (body) => {
  const {
    name,
    description,
    instructions,
    category,
    fields: rawFields,
    comparison: rawComparison,
    sortOrder,
  } = body;

  if (typeof name !== "string" || !name.trim() || name.length > MAX_NAME_LEN) {
    throw new BadRequestError(`name must be a non-empty string up to ${MAX_NAME_LEN} chars.`);
  }
  if (description !== undefined && description !== null) {
    if (typeof description !== "string" || description.length > MAX_DESC_LEN) {
      throw new BadRequestError(`description must be a string up to ${MAX_DESC_LEN} chars.`);
    }
  }
  if (instructions !== undefined && instructions !== null) {
    if (typeof instructions !== "string" || instructions.length > MAX_INSTRUCTIONS_LEN) {
      throw new BadRequestError(
        `instructions must be a string up to ${MAX_INSTRUCTIONS_LEN} chars.`,
      );
    }
  }
  if (!VALID_CATEGORIES.includes(category)) {
    throw new BadRequestError(`category must be one of ${VALID_CATEGORIES.join(", ")}.`);
  }
  if (!Array.isArray(rawFields) || rawFields.length === 0 || rawFields.length > MAX_FIELDS) {
    throw new BadRequestError(`fields must be an array of 1–${MAX_FIELDS} field definitions.`);
  }

  const seen = new Set();
  const fields = rawFields.map((field, i) => validateFieldDef(field, i, seen));
  const fieldKeys = new Set(fields.map((f) => f.key));
  const comparison = validateComparison(rawComparison, fieldKeys);

  if (sortOrder !== undefined && sortOrder !== null) {
    if (!Number.isInteger(sortOrder) || sortOrder < 0) {
      throw new BadRequestError("sortOrder must be a non-negative integer.");
    }
  }

  return {
    name: name.trim(),
    description: (description ?? "").trim(),
    instructions: (instructions ?? "").trim(),
    category,
    fields,
    comparison,
    sortOrder: sortOrder ?? null,
  };
};

// ── record-value validation ───────────────────────────────────────────────────

const validateRecordValues = (rawValues, fields, partial = false) => {
  if (rawValues === null || rawValues === undefined) {
    if (!partial) throw new BadRequestError("values is required.");
    return {};
  }
  if (typeof rawValues !== "object" || Array.isArray(rawValues)) {
    throw new BadRequestError("values must be an object.");
  }

  const allowedKeys = new Set(fields.map((f) => f.key));
  for (const key of Object.keys(rawValues)) {
    if (!allowedKeys.has(key)) {
      throw new BadRequestError(`Unknown field key "${key}" in values.`);
    }
  }

  const result = {};
  for (const field of fields) {
    const { key, type, required, min, max, choices } = field;
    const hasValue = Object.hasOwn(rawValues, key);
    const raw = rawValues[key];

    if (raw === null || raw === undefined) {
      if (!hasValue) {
        // Field not supplied: skip in partial writes; check required in full writes
        if (!partial && required) throw new BadRequestError(`Field "${key}" is required.`);
        // omitted optional (or partial omit): missing is distinct from null
        continue;
      }
      // Field explicitly set to null
      if (required && !partial) {
        throw new BadRequestError(`Field "${key}" is required and cannot be cleared.`);
      }
      result[key] = null;
      continue;
    }

    if (type === "number") {
      if (!Number.isFinite(raw)) {
        throw new BadRequestError(`Field "${key}": enter a valid number.`);
      }
      if (min !== undefined && raw < min) {
        throw new BadRequestError(`Field "${key}": value must be at least ${min}.`);
      }
      if (max !== undefined && raw > max) {
        throw new BadRequestError(`Field "${key}": value must be at most ${max}.`);
      }
      result[key] = raw;
    } else if (type === "duration") {
      if (!Number.isInteger(raw) || raw < 1) {
        throw new BadRequestError(`Field "${key}": enter a positive whole number of seconds.`);
      }
      const mn = min ?? 1;
      const mx = max ?? Number.MAX_SAFE_INTEGER;
      if (raw < mn || raw > mx) {
        throw new BadRequestError(
          `Field "${key}": duration must be between ${mn} and ${mx} seconds.`,
        );
      }
      result[key] = raw;
    } else if (type === "enum") {
      if (!choices.includes(raw)) {
        throw new BadRequestError(`Field "${key}": choose one of ${choices.join(", ")}.`);
      }
      result[key] = raw;
    } else if (type === "text") {
      if (typeof raw !== "string" || raw.length > MAX_TEXT_VALUE_LEN) {
        throw new BadRequestError(
          `Field "${key}": enter a text value up to ${MAX_TEXT_VALUE_LEN} chars.`,
        );
      }
      result[key] = raw;
    }
  }

  // Validate required fields in a full write
  if (!partial) {
    for (const field of fields) {
      if (field.required && !Object.hasOwn(result, field.key)) {
        throw new BadRequestError(`Field "${field.key}" is required.`);
      }
    }
  }

  return result;
};

// ── helpers ───────────────────────────────────────────────────────────────────

const readJson = (record, key) => {
  try {
    return JSON.parse(record.getString(key) || "null");
  } catch {
    return null;
  }
};

const queryValue = (event, key) => {
  const requestInfo = typeof event.requestInfo === "function" ? event.requestInfo() : null;
  const infoQuery =
    requestInfo && requestInfo.query && typeof requestInfo.query === "object"
      ? requestInfo.query[key]
      : undefined;
  if (typeof infoQuery === "string") return infoQuery;
  if (Array.isArray(infoQuery) && typeof infoQuery[0] === "string") return infoQuery[0];

  const urlQuery =
    event.request && event.request.url && typeof event.request.url.query === "function"
      ? event.request.url.query()
      : null;
  if (urlQuery && typeof urlQuery.get === "function") return urlQuery.get(key);
  if (urlQuery && typeof urlQuery === "object") {
    const raw = urlQuery[key];
    if (typeof raw === "string") return raw;
    if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0];
  }
  return null;
};

const defData = (record) => ({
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
  fields: readJson(record, "fields") ?? [],
  comparison: readJson(record, "comparison"),
  created: record.getString("created"),
  updated: record.getString("updated"),
});

const recData = (record) => ({
  id: record.id,
  ownerId: record.getString("owner"),
  definitionId: record.getString("definition_id"),
  definitionVersion: record.getInt("definition_version"),
  definitionSnapshot: readJson(record, "definition_snapshot"),
  recordedAt: record.getString("recorded_at"),
  localDate: record.getString("local_date") || null,
  notes: record.getString("notes") || null,
  values: readJson(record, "values") ?? {},
  operationId: record.getString("operation_id") || null,
  revision: record.getInt("revision") || 1,
  created: record.getString("created"),
  updated: record.getString("updated"),
});

const parseDate = (value) => {
  if (typeof value !== "string") return null;
  const d = new Date(value);
  if (isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
};

const validateRecordedAt = (value) => {
  if (typeof value !== "string")
    throw new BadRequestError("recordedAt must be an ISO timestamp string.");
  const d = new Date(value);
  if (isNaN(d.getTime())) throw new BadRequestError("recordedAt must be a valid ISO timestamp.");
  return d.toISOString();
};

// ── definition handlers ───────────────────────────────────────────────────────

const listDefinitions = (event) => {
  const owner = event.auth.id;
  const includeArchived = queryValue(event, "includeArchived") === "true";

  // System definitions (no owner, published)
  const systemDefs = event.app.findRecordsByFilter(
    DEF_COLLECTION,
    "source = 'system' && status = 'published'",
    "sort_order,name",
    200,
    0,
  );

  // Owner's definitions
  const ownerFilter = includeArchived
    ? "owner = {:owner} && source = 'user'"
    : "owner = {:owner} && source = 'user' && status != 'archived'";
  const ownerDefs = event.app.findRecordsByFilter(
    DEF_COLLECTION,
    ownerFilter,
    "status,name",
    500,
    0,
    { owner },
  );

  return event.json(200, {
    definitions: [...systemDefs, ...ownerDefs].map(defData),
    schemaVersion: 1,
  });
};

const getDefinition = (event) => {
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  let record;
  try {
    record = event.app.findRecordById(DEF_COLLECTION, id);
  } catch {
    throw new ApiError(404, "Definition not found.");
  }
  const source = record.getString("source");
  const ownerId = record.getString("owner");
  if (source !== "system" && ownerId !== owner) {
    throw new ApiError(404, "Definition not found.");
  }
  return event.json(200, defData(record));
};

const listDefinitionVersions = (event) => {
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  let base;
  try {
    base = event.app.findRecordById(DEF_COLLECTION, id);
  } catch {
    throw new ApiError(404, "Definition not found.");
  }
  const source = base.getString("source");
  const ownerId = base.getString("owner");
  if (source !== "system" && ownerId !== owner) {
    throw new ApiError(404, "Definition not found.");
  }
  const slug = base.getString("slug");

  const filter =
    source === "system"
      ? "slug = {:slug} && source = 'system'"
      : "slug = {:slug} && owner = {:owner} && source = 'user'";
  const records = event.app.findRecordsByFilter(DEF_COLLECTION, filter, "version", 100, 0, {
    slug,
    owner,
  });
  return event.json(200, { versions: records.map(defData) });
};

const createDefinition = (event) => {
  const owner = event.auth.id;
  const body = event.requestInfo().body;

  const { slug: rawSlug, ...rest } = body;
  if (typeof rawSlug !== "string" || !slugPattern.test(rawSlug) || rawSlug.length > 100) {
    throw new BadRequestError(
      "slug must be a lowercase alphanumeric identifier (a–z, 0–9, _) up to 100 chars, starting with a letter.",
    );
  }
  const slug = rawSlug;

  const validated = validateDefinitionBody(rest);

  let record;
  event.app.runInTransaction((tx) => {
    // Check slug uniqueness for user definitions (version 1)
    const existing = tx.findRecordsByFilter(
      DEF_COLLECTION,
      "slug = {:slug} && owner = {:owner} && version = 1",
      "",
      1,
      0,
      { slug, owner },
    );
    if (existing.length > 0) {
      throw new ApiError(
        409,
        `A definition with slug "${slug}" already exists. Use a unique slug.`,
      );
    }

    record = new Record(tx.findCollectionByNameOrId(DEF_COLLECTION), {
      slug,
      version: 1,
      name: validated.name,
      description: validated.description,
      instructions: validated.instructions,
      category: validated.category,
      source: "user",
      owner,
      status: "draft",
      sort_order: validated.sortOrder,
      fields: JSON.stringify(validated.fields),
      comparison: validated.comparison ? JSON.stringify(validated.comparison) : null,
    });
    tx.save(record);
  });

  return event.json(201, defData(record));
};

const patchDefinition = (event) => {
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  const body = event.requestInfo().body;

  let record;
  event.app.runInTransaction((tx) => {
    try {
      record = tx.findRecordById(DEF_COLLECTION, id);
    } catch {
      throw new ApiError(404, "Definition not found.");
    }

    if (record.getString("source") === "system") {
      throw new ApiError(
        403,
        "System definitions are read-only. Clone to create your own version.",
      );
    }
    if (record.getString("owner") !== owner) {
      throw new ApiError(404, "Definition not found.");
    }
    if (record.getString("status") !== "draft") {
      throw new ApiError(
        409,
        "Only draft definitions can be edited. Publish a new version instead.",
      );
    }

    const current = {
      name: record.getString("name"),
      description: record.getString("description"),
      instructions: record.getString("instructions"),
      category: record.getString("category"),
      fields: readJson(record, "fields") ?? [],
      comparison: readJson(record, "comparison"),
      sortOrder: record.getInt("sort_order") || null,
    };

    const merged = { ...current, ...body };
    const validated = validateDefinitionBody(merged);

    record.set("name", validated.name);
    record.set("description", validated.description);
    record.set("instructions", validated.instructions);
    record.set("category", validated.category);
    record.set("sort_order", validated.sortOrder);
    record.set("fields", JSON.stringify(validated.fields));
    record.set("comparison", validated.comparison ? JSON.stringify(validated.comparison) : null);
    tx.save(record);
  });

  return event.json(200, defData(record));
};

const publishDefinition = (event) => {
  const owner = event.auth.id;
  const id = event.request.pathValue("id");

  let record;
  event.app.runInTransaction((tx) => {
    try {
      record = tx.findRecordById(DEF_COLLECTION, id);
    } catch {
      throw new ApiError(404, "Definition not found.");
    }
    if (record.getString("source") === "system") {
      throw new ApiError(403, "System definitions cannot be published by users.");
    }
    if (record.getString("owner") !== owner) {
      throw new ApiError(404, "Definition not found.");
    }
    if (record.getString("status") !== "draft") {
      throw new ApiError(409, "Only drafts can be published.");
    }

    // Validate that the definition is complete enough to publish
    const fields = readJson(record, "fields") ?? [];
    if (fields.length === 0) {
      throw new BadRequestError("Cannot publish a definition with no fields.");
    }

    record.set("status", "published");
    tx.save(record);
  });

  return event.json(200, defData(record));
};

const archiveDefinition = (event) => {
  const owner = event.auth.id;
  const id = event.request.pathValue("id");

  let record;
  event.app.runInTransaction((tx) => {
    try {
      record = tx.findRecordById(DEF_COLLECTION, id);
    } catch {
      throw new ApiError(404, "Definition not found.");
    }
    if (record.getString("source") === "system") {
      throw new ApiError(403, "System definitions cannot be archived by users.");
    }
    if (record.getString("owner") !== owner) {
      throw new ApiError(404, "Definition not found.");
    }
    if (record.getString("status") === "archived") {
      throw new ApiError(409, "Definition is already archived.");
    }

    record.set("status", "archived");
    tx.save(record);
  });

  return event.json(200, defData(record));
};

const newVersionDefinition = (event) => {
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  const body = event.requestInfo().body;

  let newRecord;
  event.app.runInTransaction((tx) => {
    let base;
    try {
      base = tx.findRecordById(DEF_COLLECTION, id);
    } catch {
      throw new ApiError(404, "Definition not found.");
    }
    if (base.getString("source") === "system") {
      throw new ApiError(
        403,
        "Use the clone action to create a user-owned copy of a system definition.",
      );
    }
    if (base.getString("owner") !== owner) {
      throw new ApiError(404, "Definition not found.");
    }
    if (base.getString("status") !== "published") {
      throw new ApiError(409, "Only published definitions can spawn a new version.");
    }

    const slug = base.getString("slug");
    // Find highest existing version for this slug+owner
    const existing = tx.findRecordsByFilter(
      DEF_COLLECTION,
      "slug = {:slug} && owner = {:owner}",
      "-version",
      1,
      0,
      { slug, owner },
    );
    const nextVersion = existing.length > 0 ? existing[0].getInt("version") + 1 : 2;

    const baseFields = readJson(base, "fields") ?? [];
    const baseComparison = readJson(base, "comparison");
    const merged = {
      name: body?.name ?? base.getString("name"),
      description: body?.description ?? base.getString("description"),
      instructions: body?.instructions ?? base.getString("instructions"),
      category: body?.category ?? base.getString("category"),
      fields: body?.fields ?? baseFields,
      comparison: body?.comparison !== undefined ? body.comparison : baseComparison,
      sortOrder: body?.sortOrder ?? (base.getInt("sort_order") || null),
    };
    const validated = validateDefinitionBody(merged);

    newRecord = new Record(tx.findCollectionByNameOrId(DEF_COLLECTION), {
      slug,
      version: nextVersion,
      name: validated.name,
      description: validated.description,
      instructions: validated.instructions,
      category: validated.category,
      source: "user",
      owner,
      status: "draft",
      sort_order: validated.sortOrder,
      fields: JSON.stringify(validated.fields),
      comparison: validated.comparison ? JSON.stringify(validated.comparison) : null,
    });
    tx.save(newRecord);
  });

  return event.json(201, defData(newRecord));
};

const cloneDefinition = (event) => {
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  const body = event.requestInfo().body;

  let newRecord;
  event.app.runInTransaction((tx) => {
    let base;
    try {
      base = tx.findRecordById(DEF_COLLECTION, id);
    } catch {
      throw new ApiError(404, "Definition not found.");
    }
    const source = base.getString("source");
    const ownerId = base.getString("owner");
    if (source !== "system" && ownerId !== owner) {
      throw new ApiError(404, "Definition not found.");
    }

    const baseSlug = base.getString("slug");
    const rawSlug = body?.slug;
    let newSlug;
    if (rawSlug !== undefined) {
      if (typeof rawSlug !== "string" || !slugPattern.test(rawSlug) || rawSlug.length > 100) {
        throw new BadRequestError(
          "slug must be a lowercase alphanumeric identifier up to 100 chars.",
        );
      }
      newSlug = rawSlug;
    } else {
      newSlug = `${baseSlug}_copy`.slice(0, 100);
    }

    // Check new slug doesn't already exist for user
    const existing = tx.findRecordsByFilter(
      DEF_COLLECTION,
      "slug = {:slug} && owner = {:owner} && version = 1",
      "",
      1,
      0,
      { slug: newSlug, owner },
    );
    if (existing.length > 0) {
      throw new ApiError(
        409,
        `A definition with slug "${newSlug}" already exists. Provide a different slug.`,
      );
    }

    const baseFields = readJson(base, "fields") ?? [];
    const baseComparison = readJson(base, "comparison");
    const merged = {
      name: body?.name ?? `${base.getString("name")} (copy)`,
      description: body?.description ?? base.getString("description"),
      instructions: body?.instructions ?? base.getString("instructions"),
      category: body?.category ?? base.getString("category"),
      fields: body?.fields ?? baseFields,
      comparison: body?.comparison !== undefined ? body.comparison : baseComparison,
      sortOrder: body?.sortOrder ?? null,
    };
    const validated = validateDefinitionBody(merged);

    newRecord = new Record(tx.findCollectionByNameOrId(DEF_COLLECTION), {
      slug: newSlug,
      version: 1,
      name: validated.name,
      description: validated.description,
      instructions: validated.instructions,
      category: validated.category,
      source: "user",
      owner,
      status: "draft",
      sort_order: validated.sortOrder,
      fields: JSON.stringify(validated.fields),
      comparison: validated.comparison ? JSON.stringify(validated.comparison) : null,
    });
    tx.save(newRecord);
  });

  return event.json(201, defData(newRecord));
};

// ── record handlers ───────────────────────────────────────────────────────────

const listRecords = (event) => {
  const owner = event.auth.id;
  const definitionId = queryValue(event, "definitionId");
  const start = queryValue(event, "start");
  const end = queryValue(event, "end");
  const rawLimit = queryValue(event, "limit");
  const cursor = queryValue(event, "cursor");

  const limit = Math.min(
    rawLimit ? parseInt(rawLimit, 10) || DEFAULT_RECORDS_PAGE : DEFAULT_RECORDS_PAGE,
    MAX_RECORDS_PAGE,
  );

  let filter = "owner = {:owner}";
  const params = { owner };

  if (definitionId) {
    filter += " && definition_id = {:definitionId}";
    params.definitionId = definitionId;
  }
  if (start) {
    const startDate = parseDate(start);
    if (!startDate) throw new BadRequestError("start must be a valid date (YYYY-MM-DD).");
    filter += " && recorded_at >= {:start}";
    params.start = startDate + "T00:00:00.000Z";
  }
  if (end) {
    const endDate = parseDate(end);
    if (!endDate) throw new BadRequestError("end must be a valid date (YYYY-MM-DD).");
    filter += " && recorded_at <= {:end}";
    params.end = endDate + "T23:59:59.999Z";
  }
  if (cursor) {
    filter += " && recorded_at < {:cursor}";
    params.cursor = cursor;
  }

  const records = event.app.findRecordsByFilter(
    REC_COLLECTION,
    filter,
    "-recorded_at",
    limit + 1,
    0,
    params,
  );

  const hasMore = records.length > limit;
  const page = records.slice(0, limit);
  const nextCursor = hasMore ? page[page.length - 1].getString("recorded_at") : null;

  return event.json(200, {
    records: page.map(recData),
    nextCursor,
    hasMore,
  });
};

const getLatestRecord = (event) => {
  const owner = event.auth.id;
  const definitionId = queryValue(event, "definitionId");
  if (!definitionId) throw new BadRequestError("definitionId is required.");

  const records = event.app.findRecordsByFilter(
    REC_COLLECTION,
    "owner = {:owner} && definition_id = {:definitionId}",
    "-recorded_at",
    1,
    0,
    { owner, definitionId },
  );

  if (records.length === 0) {
    return event.json(200, { record: null });
  }
  return event.json(200, { record: recData(records[0]) });
};

const createRecord = (event) => {
  const owner = event.auth.id;
  const body = event.requestInfo().body;

  const {
    definitionId,
    recordedAt: rawRecordedAt,
    localDate,
    notes,
    values: rawValues,
    operationId,
  } = body;

  if (typeof definitionId !== "string" || !definitionId) {
    throw new BadRequestError("definitionId is required.");
  }

  // Look up the definition
  let defRecord;
  try {
    defRecord = event.app.findRecordById(DEF_COLLECTION, definitionId);
  } catch {
    throw new ApiError(404, "Definition not found.");
  }

  const defSource = defRecord.getString("source");
  const defOwnerId = defRecord.getString("owner");
  if (defSource !== "system" && defOwnerId !== owner) {
    throw new ApiError(404, "Definition not found.");
  }
  if (defRecord.getString("status") === "archived") {
    throw new ApiError(409, "This definition is archived and cannot receive new records.");
  }
  if (defRecord.getString("status") === "draft") {
    throw new ApiError(
      409,
      "This definition is a draft and cannot receive records until published.",
    );
  }

  const recordedAt = validateRecordedAt(rawRecordedAt);
  if (localDate !== undefined && localDate !== null && !parseDate(localDate)) {
    throw new BadRequestError("localDate must be a valid date (YYYY-MM-DD).");
  }
  if (notes !== undefined && notes !== null) {
    if (typeof notes !== "string" || notes.length > MAX_NOTES_LEN) {
      throw new BadRequestError(`notes must be a string up to ${MAX_NOTES_LEN} chars.`);
    }
  }

  const fields = readJson(defRecord, "fields") ?? [];
  const values = validateRecordValues(rawValues, fields, false);

  // Idempotency
  const operationIdStr = operationId ?? null;
  if (operationIdStr !== null) {
    if (typeof operationIdStr !== "string" || operationIdStr.length > 36) {
      throw new BadRequestError("operationId must be a string up to 36 chars.");
    }
  }

  const snapshot = defData(defRecord);
  const requestHash = $security.sha256(
    JSON.stringify([owner, definitionId, defRecord.getInt("version"), recordedAt, values]),
  );

  let record;
  event.app.runInTransaction((tx) => {
    if (operationIdStr) {
      const existing = tx.findRecordsByFilter(
        REC_COLLECTION,
        "owner = {:owner} && operation_id = {:operationId}",
        "",
        1,
        0,
        { owner, operationId: operationIdStr },
      );
      if (existing.length > 0) {
        if (existing[0].getString("request_hash") !== requestHash) {
          throw new ApiError(
            409,
            "An observation with this operation ID already exists with different data.",
          );
        }
        record = existing[0];
        return;
      }
    }

    record = new Record(tx.findCollectionByNameOrId(REC_COLLECTION), {
      owner,
      definition_id: definitionId,
      definition_version: defRecord.getInt("version"),
      definition_snapshot: JSON.stringify(snapshot),
      recorded_at: recordedAt,
      local_date: localDate ?? "",
      notes: notes ?? "",
      values: JSON.stringify(values),
      operation_id: operationIdStr ?? "",
      request_hash: requestHash,
      revision: 1,
    });
    tx.save(record);
  });

  return event.json(201, recData(record));
};

const patchRecord = (event) => {
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  const body = event.requestInfo().body;

  let record;
  event.app.runInTransaction((tx) => {
    try {
      record = tx.findRecordById(REC_COLLECTION, id);
    } catch {
      throw new ApiError(404, "Record not found.");
    }
    if (record.getString("owner") !== owner) {
      throw new ApiError(404, "Record not found.");
    }

    const expectedRevision = body?.expectedRevision;
    const currentRevision = record.getInt("revision") || 1;
    if (expectedRevision !== undefined && expectedRevision !== null) {
      if (!Number.isInteger(expectedRevision) || expectedRevision !== currentRevision) {
        throw new ApiError(409, "Record was modified by another request. Reload and retry.");
      }
    }

    if (body?.recordedAt !== undefined) {
      const recordedAt = validateRecordedAt(body.recordedAt);
      record.set("recorded_at", recordedAt);
    }
    if (body?.localDate !== undefined) {
      if (body.localDate !== null && !parseDate(body.localDate)) {
        throw new BadRequestError("localDate must be a valid date (YYYY-MM-DD).");
      }
      record.set("local_date", body.localDate ?? "");
    }
    if (body?.notes !== undefined) {
      const notes = body.notes;
      if (notes !== null && (typeof notes !== "string" || notes.length > MAX_NOTES_LEN)) {
        throw new BadRequestError(`notes must be a string up to ${MAX_NOTES_LEN} chars.`);
      }
      record.set("notes", notes ?? "");
    }
    if (body?.values !== undefined) {
      const snapshot = readJson(record, "definition_snapshot");
      const fields = snapshot?.fields ?? [];
      const currentValues = readJson(record, "values") ?? {};
      const patch = validateRecordValues(body.values, fields, true);
      const merged = { ...currentValues, ...patch };
      // Remove explicitly nulled values
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) delete merged[k];
      }
      record.set("values", JSON.stringify(merged));
    }

    record.set("revision", currentRevision + 1);
    tx.save(record);
  });

  return event.json(200, recData(record));
};

const deleteRecord = (event) => {
  const owner = event.auth.id;
  const id = event.request.pathValue("id");

  event.app.runInTransaction((tx) => {
    let record;
    try {
      record = tx.findRecordById(REC_COLLECTION, id);
    } catch {
      throw new ApiError(404, "Record not found.");
    }
    if (record.getString("owner") !== owner) {
      throw new ApiError(404, "Record not found.");
    }
    tx.delete(record);
  });

  return event.noContent(204);
};

module.exports = {
  listDefinitions,
  getDefinition,
  listDefinitionVersions,
  createDefinition,
  patchDefinition,
  publishDefinition,
  archiveDefinition,
  newVersionDefinition,
  cloneDefinition,
  listRecords,
  getLatestRecord,
  createRecord,
  patchRecord,
  deleteRecord,
  // Exported for testing
  validateFieldDef,
  validateDefinitionBody,
  validateRecordValues,
};
