/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const test = require("node:test");
global.BadRequestError = class BadRequestError extends Error {};
global.NotFoundError = class NotFoundError extends Error {};
global.__hooks = __dirname;
const { preview } = require("./program-model-v2-session-reuse.cjs");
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
  id === path.join(__dirname, "templates.js") ? load("templates.js") : require(id),
);
const template = {
  id: "abc123456789012",
  updated: "2026-12-21",
  name: "Strength",
  description: "Controlled movement",
  sessionType: "strength",
  optional: true,
  plannedDurationMin: 45,
  components: [
    {
      key: "original",
      name: "Pull ups",
      instructions: "Full range",
      durationMin: 15,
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
    { plannedDurationMax: 60 },
    { plannedRpeMin: 5 },
    { plannedIntensity: "hard" },
    { requiredMeasurements: ["rpe"] },
    { sessionType: "rest" },
    {
      components: [{ ...template.components[0], routine: { id: "a", name: "Circuit", round: 1 } }],
    },
    { components: [{ ...template.components[0], durationMax: 20 }] },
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
