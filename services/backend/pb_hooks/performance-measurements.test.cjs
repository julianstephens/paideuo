/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");

global.BadRequestError = class BadRequestError extends Error {
  constructor(msg) {
    super(msg);
    this.name = "BadRequestError";
  }
};
global.ApiError = class ApiError extends Error {
  constructor(status, msg) {
    super(msg);
    this.status = status;
  }
};
global.$security = { sha256: (s) => s, randomString: () => "test-id" };
global.__hooks = __dirname;

const compile = (filename, replacements = {}) => {
  const result = new Module(filename);
  result.filename = filename;
  result.paths = Module._nodeModulePaths(path.dirname(filename));
  const nativeRequire = Module.prototype.require.bind(result);
  result.require = (id) => replacements[id] ?? nativeRequire(id);
  result._compile(fs.readFileSync(filename, "utf8"), filename);
  return result.exports;
};

const { validateFieldDef, validateDefinitionBody, validateRecordValues, listDefinitions } = compile(
  path.join(__dirname, "performance-measurements-v1.js"),
);

// ── validateFieldDef ──────────────────────────────────────────────────────────

test("validateFieldDef: accepts a valid number field", () => {
  const seen = new Set();
  const result = validateFieldDef(
    {
      key: "added_load",
      label: "Added load",
      type: "number",
      required: true,
      unit: "kg",
      min: -200,
      max: 200,
      step: 0.5,
      help: "Weight",
    },
    0,
    seen,
  );
  assert.equal(result.key, "added_load");
  assert.equal(result.type, "number");
  assert.equal(result.unit, "kg");
  assert.equal(result.min, -200);
  assert.equal(result.max, 200);
  assert.ok(seen.has("added_load"));
});

test("validateFieldDef: accepts a valid duration field", () => {
  const seen = new Set();
  const result = validateFieldDef(
    {
      key: "hang_duration",
      label: "Hang duration",
      type: "duration",
      required: true,
      min: 1,
      max: 300,
    },
    0,
    seen,
  );
  assert.equal(result.type, "duration");
  assert.equal(result.min, 1);
  assert.equal(result.max, 300);
});

test("validateFieldDef: accepts a valid enum field", () => {
  const seen = new Set();
  const result = validateFieldDef(
    {
      key: "grip",
      label: "Grip type",
      type: "enum",
      required: false,
      choices: ["open", "half_crimp", "full_crimp"],
    },
    0,
    seen,
  );
  assert.deepEqual(result.choices, ["open", "half_crimp", "full_crimp"]);
});

test("validateFieldDef: accepts a valid text field", () => {
  const seen = new Set();
  const result = validateFieldDef(
    { key: "notes", label: "Notes", type: "text", required: false },
    0,
    seen,
  );
  assert.equal(result.type, "text");
});

test("validateFieldDef: rejects duplicate keys", () => {
  const seen = new Set(["added_load"]);
  assert.throws(
    () =>
      validateFieldDef({ key: "added_load", label: "L", type: "number", required: false }, 0, seen),
    /used more than once/,
  );
});

test("validateFieldDef: rejects invalid key format", () => {
  const seen = new Set();
  for (const key of ["1bad", "Bad-key", "bad key", ""]) {
    assert.throws(
      () => validateFieldDef({ key, label: "L", type: "number", required: false }, 0, seen),
      /key must be/,
    );
  }
});

test("validateFieldDef: rejects unknown type", () => {
  const seen = new Set();
  assert.throws(
    () => validateFieldDef({ key: "x", label: "X", type: "boolean", required: false }, 0, seen),
    /type must be/,
  );
});

test("validateFieldDef: rejects unit on duration field", () => {
  const seen = new Set();
  assert.throws(
    () =>
      validateFieldDef(
        { key: "d", label: "D", type: "duration", required: false, unit: "kg" },
        0,
        seen,
      ),
    /unit is only valid for number/,
  );
});

test("validateFieldDef: rejects duration with min < 1", () => {
  const seen = new Set();
  assert.throws(
    () =>
      validateFieldDef({ key: "d", label: "D", type: "duration", required: true, min: 0 }, 0, seen),
    /duration min must be at least 1/,
  );
});

test("validateFieldDef: rejects enum with choices on number field", () => {
  const seen = new Set();
  assert.throws(
    () =>
      validateFieldDef(
        { key: "x", label: "X", type: "number", required: false, choices: ["a"] },
        0,
        seen,
      ),
    /choices are not valid/,
  );
});

test("validateFieldDef: rejects enum with no choices", () => {
  const seen = new Set();
  assert.throws(
    () =>
      validateFieldDef(
        { key: "x", label: "X", type: "enum", required: false, choices: [] },
        0,
        seen,
      ),
    /enum requires/,
  );
});

test("validateFieldDef: rejects invalid unit", () => {
  const seen = new Set();
  assert.throws(
    () =>
      validateFieldDef(
        { key: "x", label: "X", type: "number", required: false, unit: "stones" },
        0,
        seen,
      ),
    /unit must be one of/,
  );
});

test("validateFieldDef: strips undefined optional sub-fields", () => {
  const seen = new Set();
  const result = validateFieldDef(
    { key: "x", label: "X", type: "number", required: true },
    0,
    seen,
  );
  assert.ok(!Object.hasOwn(result, "unit"));
  assert.ok(!Object.hasOwn(result, "min"));
  assert.ok(!Object.hasOwn(result, "max"));
  assert.ok(!Object.hasOwn(result, "step"));
  assert.ok(!Object.hasOwn(result, "help"));
});

// ── validateDefinitionBody ────────────────────────────────────────────────────

const minimalDef = () => ({
  name: "Max hang",
  category: "climbing",
  fields: [{ key: "added_load", label: "Added load", type: "number", required: true }],
});

test("validateDefinitionBody: accepts a minimal valid definition", () => {
  const result = validateDefinitionBody(minimalDef());
  assert.equal(result.name, "Max hang");
  assert.equal(result.category, "climbing");
  assert.equal(result.fields.length, 1);
  assert.equal(result.comparison, null);
});

test("validateDefinitionBody: rejects missing name", () => {
  assert.throws(() => validateDefinitionBody({ ...minimalDef(), name: "" }), /name must be/);
  assert.throws(() => validateDefinitionBody({ ...minimalDef(), name: null }), /name must be/);
});

test("validateDefinitionBody: rejects invalid category", () => {
  assert.throws(
    () => validateDefinitionBody({ ...minimalDef(), category: "yoga" }),
    /category must be/,
  );
});

test("validateDefinitionBody: rejects too many fields", () => {
  const fields = Array.from({ length: 21 }, (_, i) => ({
    key: `field_${i + 1}`,
    label: `Field ${i + 1}`,
    type: "number",
    required: false,
  }));
  assert.throws(() => validateDefinitionBody({ ...minimalDef(), fields }), /fields must be/);
});

test("validateDefinitionBody: rejects comparison referencing unknown field", () => {
  assert.throws(
    () =>
      validateDefinitionBody({
        ...minimalDef(),
        comparison: { metric: "nonexistent", direction: "higher" },
      }),
    /comparison.metric must reference/,
  );
});

test("validateDefinitionBody: accepts valid comparison", () => {
  const result = validateDefinitionBody({
    ...minimalDef(),
    comparison: { metric: "added_load", unit: "kg", direction: "higher" },
  });
  assert.deepEqual(result.comparison, { metric: "added_load", unit: "kg", direction: "higher" });
});

// ── validateRecordValues ──────────────────────────────────────────────────────

const maxHangFields = [
  { key: "addedLoad", label: "Added load", type: "number", required: true, min: -200, max: 200 },
  {
    key: "hangDuration",
    label: "Hang duration",
    type: "duration",
    required: true,
    min: 1,
    max: 300,
  },
  { key: "rpe", label: "RPE", type: "number", required: false, min: 1, max: 10 },
  { key: "notes", label: "Notes", type: "text", required: false },
];

test("validateRecordValues: accepts a full valid submission (+15 kg, 10 sec, RPE 9)", () => {
  const result = validateRecordValues(
    { addedLoad: 15, hangDuration: 10, rpe: 9, notes: "Good hang" },
    maxHangFields,
  );
  assert.equal(result.addedLoad, 15);
  assert.equal(result.hangDuration, 10);
  assert.equal(result.rpe, 9);
  assert.equal(result.notes, "Good hang");
});

test("validateRecordValues: accepts omitted optional fields (missing != zero)", () => {
  const result = validateRecordValues({ addedLoad: 15, hangDuration: 10 }, maxHangFields);
  assert.equal(result.addedLoad, 15);
  assert.equal(result.hangDuration, 10);
  assert.ok(!Object.hasOwn(result, "rpe"), "optional omitted value should not be present");
  assert.ok(!Object.hasOwn(result, "notes"), "optional omitted value should not be present");
});

test("validateRecordValues: accepts explicit null to clear optional field", () => {
  const result = validateRecordValues(
    { addedLoad: 15, hangDuration: 10, rpe: null },
    maxHangFields,
  );
  assert.equal(result.rpe, null);
});

test("validateRecordValues: rejects missing required field", () => {
  assert.throws(
    () => validateRecordValues({ hangDuration: 10 }, maxHangFields),
    /addedLoad.*required/i,
  );
});

test("validateRecordValues: rejects null for required field in full write", () => {
  assert.throws(
    () => validateRecordValues({ addedLoad: null, hangDuration: 10 }, maxHangFields),
    /required and cannot be cleared/,
  );
});

test("validateRecordValues: rejects number out of range", () => {
  assert.throws(
    () => validateRecordValues({ addedLoad: 999, hangDuration: 10 }, maxHangFields),
    /at most 200/,
  );
  assert.throws(
    () => validateRecordValues({ addedLoad: -999, hangDuration: 10 }, maxHangFields),
    /at least -200/,
  );
});

test("validateRecordValues: rejects non-integer duration", () => {
  assert.throws(
    () => validateRecordValues({ addedLoad: 15, hangDuration: 1.5 }, maxHangFields),
    /positive whole number of seconds/,
  );
});

test("validateRecordValues: rejects duration < 1", () => {
  assert.throws(
    () => validateRecordValues({ addedLoad: 15, hangDuration: 0 }, maxHangFields),
    /positive whole number of seconds/,
  );
});

test("validateRecordValues: rejects unknown field key", () => {
  assert.throws(
    () => validateRecordValues({ addedLoad: 15, hangDuration: 10, unknownKey: "x" }, maxHangFields),
    /Unknown field key/,
  );
});

test("validateRecordValues: accepts partial update (missing required still ok)", () => {
  const result = validateRecordValues({ rpe: 7 }, maxHangFields, true);
  assert.equal(result.rpe, 7);
  assert.ok(!Object.hasOwn(result, "addedLoad"));
});

test("validateRecordValues: accepts assisted hang (negative addedLoad)", () => {
  const result = validateRecordValues({ addedLoad: -20, hangDuration: 15 }, maxHangFields);
  assert.equal(result.addedLoad, -20);
});

test("validateRecordValues: rejects enum value not in choices", () => {
  const fields = [
    { key: "grip", label: "Grip", type: "enum", required: true, choices: ["open", "half_crimp"] },
  ];
  assert.throws(() => validateRecordValues({ grip: "pinch" }, fields), /choose one of/i);
});

test("validateRecordValues: accepts valid enum value", () => {
  const fields = [
    { key: "grip", label: "Grip", type: "enum", required: true, choices: ["open", "half_crimp"] },
  ];
  const result = validateRecordValues({ grip: "half_crimp" }, fields);
  assert.equal(result.grip, "half_crimp");
});

test("listDefinitions: accepts query from requestInfo().query shape", () => {
  const fakeRecord = {
    id: "def1",
    getInt(name) {
      if (name === "version") return 1;
      if (name === "sort_order") return 1;
      return 0;
    },
    getString(name) {
      const values = {
        slug: "max_hang_20mm_two_hands",
        name: "Max hang",
        description: "",
        instructions: "",
        category: "climbing",
        source: "system",
        owner: "",
        status: "published",
        fields: "[]",
        comparison: "null",
        created: "2026-01-01T00:00:00.000Z",
        updated: "2026-01-01T00:00:00.000Z",
      };
      return values[name] ?? "";
    },
  };
  const filters = [];
  const event = {
    auth: { id: "owner_1" },
    requestInfo: () => ({ query: { includeArchived: "true" } }),
    app: {
      findRecordsByFilter(collection, filter, sort, limit, offset, params) {
        filters.push({ collection, filter, sort, limit, offset, params });
        return [fakeRecord];
      },
    },
    json(status, body) {
      return { status, body };
    },
  };
  const response = listDefinitions(event);
  assert.equal(response.status, 200);
  assert.equal(response.body.definitions.length, 2);
  assert.equal(filters[1].filter, "owner = {:owner} && source = 'user'");
});
