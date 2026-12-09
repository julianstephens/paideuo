const definitions = "paideuo_measurement_definitions";
const attempts = "paideuo_measurement_attempts";
const keyPattern = /^[a-z][a-z0-9-]{0,63}$/;
const fieldPattern = /^[a-z][a-zA-Z0-9_]{0,63}$/;
const submissionPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const isObject = (value) => value && typeof value === "object" && !Array.isArray(value);
const read = (record, field) => JSON.parse(record.getString(field));
const hasText = (value, max = 120) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
const only = (value, keys) =>
  isObject(value) && Object.keys(value).every((key) => keys.includes(key));
const bounds = ["minimum", "maximum", "exclusiveMinimum"];

const definitionData = (record) => ({
  key: record.getString("protocol_key"),
  version: record.getInt("version"),
  ...read(record, "protocol"),
});

const validField = (field) => {
  if (
    !only(field, ["key", "label", "type", "unit", "required", "choices", ...bounds]) ||
    typeof field.key !== "string" ||
    !fieldPattern.test(field.key) ||
    !hasText(field.label) ||
    (field.unit !== undefined && !hasText(field.unit, 32)) ||
    typeof field.required !== "boolean"
  )
    return false;

  if (field.type === "choice") {
    return (
      !bounds.some((key) => Object.hasOwn(field, key)) &&
      Array.isArray(field.choices) &&
      field.choices.length > 0 &&
      field.choices.length <= 20 &&
      field.choices.every(
        (option) =>
          only(option, ["value", "label"]) && hasText(option.value, 64) && hasText(option.label),
      ) &&
      new Set(field.choices.map(({ value }) => value)).size === field.choices.length
    );
  }
  return (
    ["decimal", "integer"].includes(field.type) &&
    field.choices === undefined &&
    bounds.every((key) => !Object.hasOwn(field, key) || Number.isFinite(field[key])) &&
    (field.minimum === undefined ||
      field.maximum === undefined ||
      field.minimum <= field.maximum) &&
    (field.exclusiveMinimum === undefined ||
      field.maximum === undefined ||
      field.exclusiveMinimum < field.maximum)
  );
};

const validateDefinition = (record) => {
  const key = record.getString("protocol_key");
  const version = record.getInt("version");
  const protocol = read(record, "protocol");
  if (
    !keyPattern.test(key) ||
    !positiveInteger(version) ||
    !only(protocol, ["title", "setup", "fields"]) ||
    !hasText(protocol.title) ||
    !Array.isArray(protocol.setup) ||
    protocol.setup.length > 12 ||
    !protocol.setup.every(
      (item) => only(item, ["label", "value"]) && hasText(item.label) && hasText(item.value, 240),
    ) ||
    !Array.isArray(protocol.fields) ||
    protocol.fields.length < 1 ||
    protocol.fields.length > 20 ||
    !protocol.fields.every(validField) ||
    new Set(protocol.fields.map((field) => field.key)).size !== protocol.fields.length
  )
    throw new BadRequestError("Invalid measurement definition.");
};

const catalog = (event) => {
  const rows = event.app.findRecordsByFilter(definitions, "", "protocol_key,-version", 0, 0);
  const latest = new Map();
  for (const row of rows) {
    const key = row.getString("protocol_key");
    if (!latest.has(key)) latest.set(key, definitionData(row));
  }
  return event.json(200, [...latest.values()]);
};

const findDefinition = (app, key, version) => {
  const [record] = app.findRecordsByFilter(
    definitions,
    "protocol_key = {:key} && version = {:version}",
    "",
    1,
    0,
    { key, version },
  );
  if (!record) throw new NotFoundError("Measurement definition unavailable.");
  return definitionData(record);
};

const attemptData = (record, definition) => ({
  id: record.id,
  date: record.getString("date"),
  recordedAt: record.getInt("recorded_at"),
  definition,
  values: read(record, "actual_values"),
  notes: record.getString("notes"),
});

const validValue = (value, field) => {
  if (field.type === "choice") return field.choices.some((option) => option.value === value);
  return (
    Number.isFinite(value) &&
    (field.type !== "integer" || Number.isSafeInteger(value)) &&
    (field.minimum === undefined || value >= field.minimum) &&
    (field.maximum === undefined || value <= field.maximum) &&
    (field.exclusiveMinimum === undefined || value > field.exclusiveMinimum)
  );
};

const normalizeValues = (values, fields) => {
  if (
    !only(
      values,
      fields.map((field) => field.key),
    )
  ) {
    throw new BadRequestError("Use the fields in the measurement definition.");
  }
  return Object.fromEntries(
    fields.flatMap((field) => {
      if (!Object.hasOwn(values, field.key) && !field.required) return [];
      const value = values[field.key];
      if (!validValue(value, field))
        throw new BadRequestError("Enter a valid " + field.label + ".");
      return [[field.key, value]];
    }),
  );
};

const submit = (event) => {
  const { parse } = require(__hooks + "/calendar-dates.js");
  const body = event.requestInfo().body;
  const { definitionKey: key, version, date, submissionId, notes = "" } = body;
  if (
    !only(body, ["definitionKey", "version", "date", "submissionId", "notes", "values"]) ||
    typeof key !== "string" ||
    !keyPattern.test(key) ||
    !positiveInteger(version) ||
    !parse(date) ||
    typeof submissionId !== "string" ||
    !submissionPattern.test(submissionId) ||
    typeof notes !== "string" ||
    notes.length > 10000
  )
    throw new BadRequestError("Invalid measurement attempt.");

  const owner = event.auth.id;
  let result;
  event.app.runInTransaction((tx) => {
    const [existing] = tx.findRecordsByFilter(
      attempts,
      "owner = {:owner} && submission_id = {:submissionId}",
      "",
      1,
      0,
      { owner, submissionId },
    );
    const conflict = () =>
      new ApiError(409, "This submission ID was already used for a different attempt.");
    if (
      existing &&
      (existing.getString("protocol_key") !== key ||
        existing.getInt("version") !== version ||
        existing.getString("date") !== date ||
        existing.getString("notes") !== notes.trim())
    )
      throw conflict();

    const definition = findDefinition(tx, key, version);
    if (existing) {
      const saved = read(existing, "actual_values");
      if (
        !isObject(body.values) ||
        Object.keys(body.values).length !== Object.keys(saved).length ||
        !Object.entries(saved).every(
          ([field, value]) => Object.hasOwn(body.values, field) && body.values[field] === value,
        )
      )
        throw conflict();
      require(__hooks + "/performance-measurement-reconcile.js").reconcile(tx, [existing]);
      result = attemptData(existing, definition);
      return;
    }

    const values = normalizeValues(body.values, definition.fields);
    const record = new Record(tx.findCollectionByNameOrId(attempts), {
      owner,
      protocol_key: key,
      version,
      submission_id: submissionId,
      date,
      recorded_at: Date.now(),
      actual_values: values,
      notes: notes.trim(),
    });
    tx.save(record);
    require(__hooks + "/performance-measurement-reconcile.js").reconcile(tx, [record]);
    result = attemptData(record, definition);
  });
  return event.json(200, result);
};

const history = (event) => {
  const { parse } = require(__hooks + "/calendar-dates.js");
  const query = event.request.url.query();
  const key = query.get("definitionKey");
  const versionText = query.get("version");
  const through = query.get("throughDate");
  const before = query.get("before");
  const limitText = query.get("limit") || "20";
  const version = Number(versionText);
  const limit = Number(limitText);
  if (
    !keyPattern.test(key) ||
    (versionText && (!/^\d+$/.test(versionText) || !positiveInteger(version))) ||
    (through && !parse(through)) ||
    (before && !/^[a-z0-9]{15}$/.test(before)) ||
    !/^\d+$/.test(limitText) ||
    !positiveInteger(limit) ||
    limit > 50
  )
    throw new BadRequestError("Invalid measurement history query.");

  const params = { owner: event.auth.id, key, version, through };
  const filters = ["owner = {:owner}", "protocol_key = {:key}"];
  if (versionText) filters.push("version = {:version}");
  if (through) filters.push("date <= {:through}");
  if (before) {
    const [cursor] = event.app.findRecordsByFilter(
      attempts,
      [...filters, "id = {:before}"].join(" && "),
      "",
      1,
      0,
      { ...params, before },
    );
    if (!cursor) throw new NotFoundError("Measurement history cursor unavailable.");
    params.cursorDate = cursor.getString("date");
    params.cursorTime = cursor.getInt("recorded_at");
    params.before = before;
    filters.push(
      "(date < {:cursorDate} || (date = {:cursorDate} && (recorded_at < {:cursorTime} || (recorded_at = {:cursorTime} && id < {:before}))))",
    );
  }

  const rows = event.app.findRecordsByFilter(
    attempts,
    filters.join(" && "),
    "-date,-recorded_at,-id",
    limit + 1,
    0,
    params,
  );
  const byVersion = new Map();
  const items = rows.slice(0, limit).map((row) => {
    const version = row.getInt("version");
    if (!byVersion.has(version)) byVersion.set(version, findDefinition(event.app, key, version));
    return attemptData(row, byVersion.get(version));
  });
  return event.json(200, { items, nextCursor: rows.length > limit ? items.at(-1).id : null });
};

// oxlint-disable-next-line import/no-commonjs
module.exports = { catalog, history, submit, validateDefinition };
