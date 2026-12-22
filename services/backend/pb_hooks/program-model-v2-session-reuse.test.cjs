/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const test = require("node:test");
global.BadRequestError = class BadRequestError extends Error {};
global.NotFoundError = class NotFoundError extends Error {};
global.ApiError = class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
global.__hooks = __dirname;
const {
  preview,
  previewRoutine,
  templateFromSession,
} = require("./program-model-v2-session-reuse.cjs");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const load = (name, customRequire = require) => {
  const filename = path.join(__dirname, name);
  const source = new Module(filename, module);
  source.require = customRequire;
  source._compile(fs.readFileSync(filename, "utf8"), filename);
  return source.exports;
};
const { operations, run } = load("mcp-program-edits.cjs", (id) =>
  id === path.join(__dirname, "templates.js")
    ? load("templates.js")
    : id === path.join(__dirname, "routines.js")
      ? load("routines.js")
      : require(id),
);
const template = {
  id: "abc123456789012",
  updated: "2026-12-21",
  name: "Strength",
  description: "Controlled movement",
  sessionType: "strength",
  optional: true,
  plannedDurationMin: 45,
  plannedDurationMax: 45,
  components: [
    {
      key: "original",
      name: "Pull ups",
      instructions: "Full range",
      durationMin: 15,
      durationMax: 15,
      classification: "strength",
      targets: { sets: 3, reps: "5", load: { value: 20, unit: "kg" } },
    },
  ],
};
test("native template preview retains authored values but no source identities", () => {
  const original = structuredClone(template);
  const result = preview({}, "owner", template);
  assert.deepEqual(result.session, {
    title: "Strength",
    notes: "Controlled movement",
    sessionType: "strength",
    priority: "optional",
    durationMinutes: 45,
    components: [
      {
        title: "Pull ups",
        instructions: "Full range",
        durationMinutes: 15,
        classification: "strength",
        targets: { sets: 3, reps: "5", load: { value: 20, unit: "kg" } },
      },
    ],
  });
  assert.deepEqual(template, original);
  assert.equal(result.templateId, template.id);
});
test("native template preview rejects unsupported prescription semantics", () => {
  for (const patch of [
    { plannedDurationMax: 30 },
    { plannedRpeMin: 9, plannedRpeMax: 5 },
    { plannedIntensity: "unknown" },
    { requiredMeasurements: ["load"] },
    { sessionType: "rest" },
    {
      components: [{ ...template.components[0], routine: { id: "a", name: "Circuit", round: 2 } }],
    },
    { components: [{ ...template.components[0], durationMax: 10 }] },
    {
      components: [{ ...template.components[0], targets: { load: { value: 20, unit: "stones" } } }],
    },
  ])
    assert.throws(() => preview({}, "owner", { ...template, ...patch }), BadRequestError);
});
test("native template preview validates current exercise ownership", () => {
  const withExercise = {
    ...template,
    components: [{ ...template.components[0], exerciseId: "abc123456789012" }],
  };
  const db = { findRecordsByFilter: () => [] };
  assert.throws(() => preview(db, "owner", withExercise), /not available/);
});
test("MCP native template preview delegates to the owner-scoped template handler", () => {
  const op = operations.get("preview_native_session_template");
  assert.equal(op.readOnly, true);
  assert.equal(op.handler, "templates");
  const fields = {
    name: template.name,
    description: template.description,
    session_type: template.sessionType,
    optional: true,
    planned_duration_min: "45",
    planned_duration_max: "45",
    components: JSON.stringify(template.components),
    updated: template.updated,
  };
  const record = {
    id: template.id,
    getString: (k) => fields[k] ?? "",
    getBool: (k) => !!fields[k],
  };
  const app = {
    findRecordsByFilter: (collection, filter, _sort, _limit, _offset, params) => {
      assert.equal(collection, "paideuo_session_templates");
      assert.equal(filter, "owner = {:owner} && id = {:id}");
      return params.owner === "owner" && params.id === template.id ? [record] : [];
    },
  };
  assert.deepEqual(run({ app }, { ownerId: "owner" }, op, { templateId: template.id }), {
    status: 200,
    value: preview({}, "owner", template),
  });
  assert.throws(
    () => run({ app }, { ownerId: "other" }, op, { templateId: template.id }),
    NotFoundError,
  );
});

test("routine preview retains order, targets and no component identities; MCP enforces owner", () => {
  const routine = {
    id: "abc123456789012",
    name: "Warm-up",
    components: [
      template.components[0],
      { ...template.components[0], name: "Push ups", key: "two" },
    ],
  };
  const original = structuredClone(routine);
  const expected = previewRoutine({}, "owner", routine);
  assert.deepEqual(
    expected.components.map((c) => c.title),
    ["Pull ups", "Push ups"],
  );
  assert.equal(
    expected.components.some((c) => "key" in c),
    false,
  );
  assert.deepEqual(routine, original);
  const op = operations.get("preview_native_routine_components");
  assert.equal(op.readOnly, true);
  const app = {
    findRecordsByFilter: (collection, filter, _sort, _limit, _offset, params) => {
      assert.equal(collection, "paideuo_routines");
      assert.equal(filter, "owner = {:owner} && id = {:id}");
      return params.owner === "owner" && params.id === routine.id
        ? [
            {
              id: routine.id,
              getString: (field) =>
                field === "name" ? routine.name : JSON.stringify(routine.components),
            },
          ]
        : [];
    },
  };
  assert.deepEqual(run({ app }, { ownerId: "owner" }, op, { routineId: routine.id }), {
    status: 200,
    value: expected,
  });
  assert.throws(
    () => run({ app }, { ownerId: "other" }, op, { routineId: routine.id }),
    NotFoundError,
  );
  assert.throws(() => previewRoutine({}, "owner", { ...routine, components: [] }), BadRequestError);
  assert.throws(
    () =>
      previewRoutine({}, "owner", {
        ...routine,
        components: Array(25).fill(routine.components[0]),
      }),
    BadRequestError,
  );
});
const sessionKey = "session-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const saved = { ...preview({}, "owner", template).session, key: sessionKey, type: "workout" };
saved.components[0].key = "component-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const state = {
  stateHash: "a".repeat(64),
  patterns: { "phase-1": { days: [{ dayIndex: 1, workouts: [saved] }] } },
};
const command = {
  programId: template.id,
  phaseKey: "phase-1",
  sessionKey,
  stateHash: state.stateHash,
  name: "Reusable strength",
};
test("saved session conversion round trips supported fields and checks state revision", () => {
  const snapshot = structuredClone(state);
  const fields = templateFromSession({}, "owner", state, command);
  assert.equal(fields.name, command.name);
  assert.equal("key" in fields.components[0], false);
  const { title, ...copied } = preview({}, "owner", fields).session;
  assert.equal(title, command.name);
  const { title: _title, key: _key, type: _type, components, ...source } = saved;
  assert.deepEqual(copied, {
    ...source,
    components: components.map(({ key: _componentKey, ...component }) => component),
  });
  assert.deepEqual(state, snapshot);
  assert.throws(
    () => templateFromSession({}, "owner", state, { ...command, stateHash: "b".repeat(64) }),
    /program changed/,
  );
  assert.throws(
    () => templateFromSession({}, "owner", state, { ...command, phaseKey: "phase-2" }),
    NotFoundError,
  );
});
test("save native template delegates to checked Library creation and never writes the source program", () => {
  let sequence = 0;
  global.$security = { randomString: () => "fresh" + ++sequence };
  global.Record = class {
    constructor(collection, fields) {
      this.collection = collection;
      this.fields = fields;
      this.id = "newtemplate1234";
    }
  };
  const dependencies = (id) => {
    if (id === path.join(__dirname, "program-model-v2-phase-plan.cjs"))
      return {
        owned: (_db, programId, owner) => {
          if (programId !== template.id || owner !== "owner")
            throw new NotFoundError("Program not found.");
          return { state };
        },
      };
    if (id.endsWith(".js") && id.startsWith(__dirname))
      return load(path.basename(id), dependencies);
    return require(id);
  };
  const { operations, run } = load("mcp-program-edits.cjs", dependencies);
  const op = operations.get("save_native_session_as_template");
  assert.equal(op.readOnly, false);
  const writes = [];
  const app = {
    findCollectionByNameOrId: (collection) => collection,
    save: (record) => writes.push(record),
    runInTransaction: (fn) => fn(app),
  };
  const before = structuredClone(state);
  assert.deepEqual(run({ app }, { ownerId: "owner" }, op, command), {
    status: 201,
    value: { id: "newtemplate1234", name: command.name },
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].collection, "paideuo_session_templates");
  assert.equal(writes[0].fields.owner, "owner");
  assert.notEqual(writes[0].fields.components[0].key, saved.components[0].key);
  assert.deepEqual(writes[0].fields.components[0].targets, saved.components[0].targets);
  assert.throws(() => run({ app }, { ownerId: "other" }, op, command), NotFoundError);
  assert.throws(
    () => run({ app }, { ownerId: "owner" }, op, { ...command, stateHash: "b".repeat(64) }),
    /program changed/,
  );
  assert.equal(writes.length, 1);
  assert.deepEqual(state, before);
});

test("reuse preserves bounded and unbounded durations and session requirements", () => {
  const source = {
    ...template,
    plannedDurationMax: 75,
    plannedIntensity: "hard",
    plannedRpeMin: 6,
    plannedRpeMax: 8,
    requiredMeasurements: ["rpe", "duration"],
    components: [
      { ...template.components[0], durationMax: null },
      { ...template.components[0], durationMin: null, durationMax: 20 },
    ],
  };
  const copied = preview({}, "owner", source).session;
  assert.equal(copied.durationMaxMinutes, 75);
  assert.equal(copied.components[0].durationMaxMinutes, null);
  assert.equal(copied.components[1].durationMaxMinutes, 20);
  assert.equal(copied.components[1].durationMinutes, undefined);
  const next = structuredClone(state);
  next.patterns["phase-1"].days[0].workouts[0] = { ...copied, key: sessionKey };
  const result = templateFromSession({}, "owner", next, command);
  assert.equal(result.plannedDurationMax, 75);
  assert.equal(result.plannedIntensity, "hard");
  assert.equal(result.plannedRpeMin, 6);
  assert.equal(result.plannedRpeMax, 8);
  assert.deepEqual(result.requiredMeasurements, ["duration", "rpe"]);
  assert.deepEqual(preview({}, "owner", result).session, { ...copied, title: command.name });
});

test("grouped template preview and save-as preserve rounds without copying source placement IDs", () => {
  const r = (round, id = "source-placement") => ({ id, name: "Circuit", round });
  const source = {
    ...template,
    components: [
      { ...template.components[0], routine: r(1) },
      { ...template.components[0], name: "Push ups", routine: r(1) },
      { ...template.components[0], routine: r(2) },
      { ...template.components[0], routine: r(1, "second-placement") },
    ],
  };
  const original = structuredClone(source);
  const copied = preview({}, "owner", source).session;
  assert.deepEqual(
    copied.components.map((c) => c.routine),
    [r(1, "routine-1"), r(1, "routine-1"), r(2, "routine-1"), r(1, "routine-2")],
  );
  assert.deepEqual(source, original);
  const next = structuredClone(state);
  next.patterns["phase-1"].days[0].workouts[0] = { ...copied, key: sessionKey };
  const result = templateFromSession({}, "owner", next, command);
  assert.deepEqual(preview({}, "owner", result).session, { ...copied, title: command.name });
  for (const components of [
    [source.components[0], { ...source.components[1], routine: r(3) }],
    [source.components[0], template.components[0], source.components[2]],
    [source.components[0], { ...source.components[1], routine: { ...r(1), name: "Different" } }],
    [source.components[0], source.components[2], source.components[1]],
  ])
    assert.throws(() => preview({}, "owner", { ...source, components }), BadRequestError);
});
