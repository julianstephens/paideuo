import {
  array,
  boolean,
  choice,
  integer,
  nullable,
  number,
  object,
  operation,
  parameter,
  ref,
  text,
} from "./shared.mjs";

// ── field-definition sub-schemas ──────────────────────────────────────────────

const fieldType = choice("number", "duration", "enum", "text");
const direction = choice("higher", "lower", "none");
const category = choice("climbing", "strength", "conditioning", "mobility", "other");
const defStatus = choice("draft", "published", "archived");
const source = choice("system", "user");

const fieldDefinition = object(
  {
    key: {
      ...text,
      maxLength: 50,
      description:
        "Stable identifier starting with a lowercase letter. Allows letters, digits, and underscores.",
    },
    label: { ...text, maxLength: 200 },
    type: fieldType,
    required: boolean,
    unit: { ...text, maxLength: 20, description: "SI or display unit (kg, lb, s, m, …)." },
    min: number,
    max: number,
    step: number,
    choices: { ...array(text), maxItems: 20, description: "Allowed values for enum fields." },
    help: { ...text, maxLength: 500 },
  },
  ["key", "label", "type", "required"],
);

const comparisonSpec = object(
  {
    metric: { ...text, description: "Field key used as the primary comparison scalar." },
    unit: text,
    direction,
  },
  ["metric", "direction"],
);

// ── definition ────────────────────────────────────────────────────────────────

const definitionCore = {
  id: text,
  slug: { ...text, maxLength: 100, description: "Stable slug shared across versions." },
  version: { ...integer, minimum: 1 },
  name: { ...text, maxLength: 200 },
  description: { ...text, maxLength: 2000 },
  instructions: { ...text, maxLength: 10000 },
  category,
  source,
  ownerId: nullable(text),
  status: defStatus,
  sortOrder: nullable(integer),
  fields: { ...array(ref("PerfFieldDefinition")), maxItems: 20 },
  comparison: nullable(ref("PerfComparisonSpec")),
  created: text,
  updated: text,
};

// ── record ────────────────────────────────────────────────────────────────────

const recordCore = {
  id: text,
  ownerId: text,
  definitionId: text,
  definitionVersion: { ...integer, minimum: 1 },
  definitionSnapshot: nullable(ref("PerfDefinition")),
  recordedAt: { ...text, format: "date-time" },
  localDate: nullable({ ...text, format: "date" }),
  notes: nullable(text),
  values: { type: "object", additionalProperties: true },
  operationId: nullable(text),
  revision: { ...integer, minimum: 1 },
  created: text,
  updated: text,
};

// ── write bodies ──────────────────────────────────────────────────────────────

const defWriteCore = {
  name: { ...text, maxLength: 200 },
  description: nullable({ ...text, maxLength: 2000 }),
  instructions: nullable({ ...text, maxLength: 10000 }),
  category,
  fields: { ...array(ref("PerfFieldDefinition")), minItems: 1, maxItems: 20 },
  comparison: nullable(ref("PerfComparisonSpec")),
  sortOrder: nullable(integer),
};

export const schemas = {
  PerfFieldDefinition: fieldDefinition,
  PerfComparisonSpec: comparisonSpec,
  PerfDefinition: object(definitionCore),
  PerfDefinitionList: object(
    {
      definitions: array(ref("PerfDefinition")),
      schemaVersion: { ...integer, minimum: 1 },
    },
    ["definitions", "schemaVersion"],
  ),
  PerfDefinitionVersionList: object({ versions: array(ref("PerfDefinition")) }, ["versions"]),
  CreatePerfDefinition: object(
    { slug: { ...text, maxLength: 100 }, ...defWriteCore },
    ["slug", "name", "category", "fields"],
  ),
  PatchPerfDefinition: object(defWriteCore, []),
  ClonePerfDefinition: object(
    { slug: { ...text, maxLength: 100 }, ...defWriteCore },
    [],
  ),
  PerfRecord: object(recordCore),
  PerfRecordList: object(
    {
      records: array(ref("PerfRecord")),
      nextCursor: nullable(text),
      hasMore: boolean,
    },
    ["records", "hasMore"],
  ),
  PerfLatestRecord: object({ record: nullable(ref("PerfRecord")) }, ["record"]),
  CreatePerfRecord: object(
    {
      definitionId: text,
      recordedAt: { ...text, format: "date-time" },
      localDate: nullable({ ...text, format: "date" }),
      notes: nullable({ ...text, maxLength: 10000 }),
      values: { type: "object", additionalProperties: true },
      operationId: nullable({ ...text, maxLength: 36 }),
    },
    ["definitionId", "recordedAt", "values"],
  ),
  PatchPerfRecord: object(
    {
      recordedAt: { ...text, format: "date-time" },
      localDate: nullable({ ...text, format: "date" }),
      notes: nullable({ ...text, maxLength: 10000 }),
      values: { type: "object", additionalProperties: true },
      expectedRevision: nullable(integer),
    },
    [],
  ),
};

// ── paths ─────────────────────────────────────────────────────────────────────

const tag = "Performance measurements";
const base = "/api/paideuo/v1/performance-measurements";
const defIdParam = parameter("id", text);
const recIdParam = parameter("id", text);

const defQueryParams = [
  parameter("includeArchived", boolean, "query", false),
];
const recQueryParams = [
  parameter("definitionId", text, "query", false),
  parameter("start", { ...text, format: "date" }, "query", false),
  parameter("end", { ...text, format: "date" }, "query", false),
  parameter("limit", { ...integer, minimum: 1, maximum: 100 }, "query", false),
  parameter("cursor", text, "query", false),
];
const latestQueryParams = [parameter("definitionId", text, "query", true)];

export const paths = {
  [base + "/definitions"]: {
    get: operation(
      "listPerfDefinitions",
      tag,
      "List system and owner performance measurement definitions",
      ref("PerfDefinitionList"),
      {
        parameters: defQueryParams,
        description:
          "Returns published system definitions and the owner's definitions (all statuses when includeArchived=true). schemaVersion identifies the field-type schema so old clients can reject unsupported types.",
      },
    ),
    post: operation(
      "createPerfDefinition",
      tag,
      "Create a user-owned draft definition",
      ref("PerfDefinition"),
      { body: ref("CreatePerfDefinition"), errors: [400, 409] },
    ),
  },
  [base + "/definitions/{id}"]: {
    get: operation(
      "getPerfDefinition",
      tag,
      "Get a single definition by ID",
      ref("PerfDefinition"),
      { parameters: [defIdParam], errors: [404] },
    ),
    patch: operation(
      "patchPerfDefinition",
      tag,
      "Update a draft definition's fields",
      ref("PerfDefinition"),
      {
        parameters: [defIdParam],
        body: ref("PatchPerfDefinition"),
        errors: [400, 403, 404, 409],
        description:
          "Merges supplied fields into the draft. Only drafts can be patched. System definitions are read-only.",
      },
    ),
  },
  [base + "/definitions/{id}/versions"]: {
    get: operation(
      "listPerfDefinitionVersions",
      tag,
      "List all versions of a definition",
      ref("PerfDefinitionVersionList"),
      { parameters: [defIdParam], errors: [404] },
    ),
  },
  [base + "/definitions/{id}/publish"]: {
    post: operation(
      "publishPerfDefinition",
      tag,
      "Publish a draft definition (makes it immutable)",
      ref("PerfDefinition"),
      {
        parameters: [defIdParam],
        errors: [403, 404, 409],
        description: "Published definitions are immutable. Create a new version to evolve a definition.",
      },
    ),
  },
  [base + "/definitions/{id}/archive"]: {
    post: operation(
      "archivePerfDefinition",
      tag,
      "Archive a user-owned definition",
      ref("PerfDefinition"),
      {
        parameters: [defIdParam],
        errors: [403, 404, 409],
        description:
          "Archived definitions cannot receive new records but historical observations remain readable.",
      },
    ),
  },
  [base + "/definitions/{id}/new-version"]: {
    post: operation(
      "newVersionPerfDefinition",
      tag,
      "Create a new draft version of a published definition",
      ref("PerfDefinition"),
      {
        parameters: [defIdParam],
        body: ref("PatchPerfDefinition"),
        errors: [400, 403, 404, 409],
        description:
          "Increments the version number and creates a draft copying the published fields. Optionally supply changed fields in the body.",
      },
    ),
  },
  [base + "/definitions/{id}/clone"]: {
    post: operation(
      "clonePerfDefinition",
      tag,
      "Clone a definition (system or own) as a new user-owned draft",
      ref("PerfDefinition"),
      {
        parameters: [defIdParam],
        body: ref("ClonePerfDefinition"),
        errors: [400, 403, 404, 409],
        description:
          "Copies the definition to the authenticated user. Provide a unique slug for the new definition.",
      },
    ),
  },
  [base + "/records"]: {
    get: operation(
      "listPerfRecords",
      tag,
      "List recorded performance observations with bounded pagination",
      ref("PerfRecordList"),
      {
        parameters: recQueryParams,
        description:
          "Returns up to limit (max 100) records in reverse chronological order. Use nextCursor for the next page.",
      },
    ),
    post: operation(
      "createPerfRecord",
      tag,
      "Save a performance observation",
      ref("PerfRecord"),
      {
        body: ref("CreatePerfRecord"),
        errors: [400, 404, 409],
        description:
          "Validates values against the definition's field types. Provide operationId for idempotent replay.",
      },
    ),
  },
  [base + "/records/latest"]: {
    get: operation(
      "getLatestPerfRecord",
      tag,
      "Get the most recent observation for a definition",
      ref("PerfLatestRecord"),
      {
        parameters: latestQueryParams,
        errors: [400],
      },
    ),
  },
  [base + "/records/{id}"]: {
    patch: operation(
      "patchPerfRecord",
      tag,
      "Correct a saved performance observation",
      ref("PerfRecord"),
      {
        parameters: [recIdParam],
        body: ref("PatchPerfRecord"),
        errors: [400, 404, 409],
        description:
          "Partial patch: only supplied values fields are merged. Null explicitly clears an optional field. Use expectedRevision to guard against concurrent edits.",
      },
    ),
    delete: operation(
      "deletePerfRecord",
      tag,
      "Delete a performance observation",
      null,
      { parameters: [recIdParam], errors: [404] },
    ),
  },
};
