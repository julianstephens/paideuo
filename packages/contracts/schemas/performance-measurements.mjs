import {
  array,
  boolean,
  choice,
  date,
  integer,
  nullable,
  number,
  object,
  operation,
  parameter,
  ref,
  text,
  timestamp,
} from "./shared.mjs";

const base = "/api/paideuo/measurements";
const tag = "Performance measurements";
const key = { ...text, pattern: "^[a-z][a-z0-9-]{0,63}$" };
const version = { ...integer, minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const notes = { ...text, maxLength: 10000 };
const values = {
  type: "object",
  additionalProperties: { anyOf: [number, text] },
  description: "Values keyed by the definition's fields. Omit unanswered optional fields.",
};

export const schemas = {
  MeasurementField: object(
    {
      key: { ...text, pattern: "^[a-z][a-zA-Z0-9_]{0,63}$" },
      label: text,
      type: choice("decimal", "integer", "choice"),
      unit: text,
      required: boolean,
      minimum: number,
      maximum: number,
      exclusiveMinimum: number,
      choices: array(object({ value: text, label: text })),
    },
    ["key", "label", "type", "required"],
  ),
  MeasurementDefinition: object({
    key,
    version,
    title: text,
    setup: array(object({ label: text, value: text })),
    fields: array(ref("MeasurementField")),
  }),
  MeasurementWrite: object(
    {
      definitionKey: key,
      version,
      date,
      submissionId: { ...text, pattern: "^[a-zA-Z0-9_-]{1,64}$" },
      values,
      notes,
    },
    ["definitionKey", "version", "date", "submissionId", "values"],
  ),
  MeasurementAttempt: object({
    id: text,
    date,
    recordedAt: timestamp,
    definition: ref("MeasurementDefinition"),
    values,
    notes,
  }),
  MeasurementHistory: object({
    items: array(ref("MeasurementAttempt")),
    nextCursor: nullable(text),
  }),
};

const query = (name, schema, required = false) => parameter(name, schema, "query", required);
export const paths = {
  "/api/paideuo/measurement-definitions": {
    get: operation(
      "listMeasurementDefinitions",
      tag,
      "List the latest version of each measurement definition",
      array(ref("MeasurementDefinition")),
    ),
  },
  [base]: {
    get: operation(
      "listMeasurementAttempts",
      tag,
      "List the owner's attempts for a protocol",
      ref("MeasurementHistory"),
      {
        parameters: [
          query("definitionKey", key, true),
          query("version", version),
          query("throughDate", date),
          query("before", text),
          query("limit", { ...integer, minimum: 1, maximum: 50, default: 20 }),
        ],
        errors: [400, 404],
        description:
          "Newest date, recording time and ID first. Use nextCursor as before with the same filters.",
      },
    ),
    post: operation(
      "recordMeasurementAttempt",
      tag,
      "Record an attempt with a specific protocol version",
      ref("MeasurementAttempt"),
      {
        body: ref("MeasurementWrite"),
        errors: [400, 404, 409],
        description:
          "Replay the same submissionId and values to recover a previous response. Reusing the ID for a different attempt returns 409.",
      },
    ),
  },
};
