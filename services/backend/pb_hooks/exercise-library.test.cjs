/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

global.BadRequestError = class BadRequestError extends Error {};
global.NotFoundError = class NotFoundError extends Error {};
global.__hooks = __dirname;

// PocketBase loads .js hooks as CommonJS although package.json uses ESM.
const filename = path.join(__dirname, "exercise-library.js");
const hook = new Module(filename, module);
hook.filename = filename;
hook.paths = Module._nodeModulePaths(__dirname);
hook._compile(fs.readFileSync(filename, "utf8"), filename);
const { exerciseFields, assertOwnedReferences, preview, convert } = hook.exports;

const fakeRecord = (id, values) => ({
  id,
  values,
  getString(key) {
    const value = this.values[key];
    return typeof value === "object" ? JSON.stringify(value) : String(value ?? "");
  },
  getBool(key) {
    return this.values[key] === true;
  },
  set(key, value) {
    this.values[key] = value;
  },
});

const fixture = () => {
  const refs = {
    paideuo_exercises: [
      fakeRecord("exercise0000001", {
        owner: "alice",
        name: "Pull up",
        is_loaded: true,
        equipment: "barbell",
        instructions: "",
      }),
      fakeRecord("exercise0000002", { owner: "bob", name: "Pull up" }),
    ],
    paideuo_scheduled_sessions: [
      fakeRecord("session00000001", {
        owner: "alice",
        deleted: false,
        scheduled_date: "2026-12-01",
        status: "completed",
        prescription_snapshot: { components: [{ key: "pull-1", name: "Pull up" }] },
      }),
      fakeRecord("session00000002", {
        owner: "bob",
        deleted: false,
        scheduled_date: "2026-12-02",
        status: "completed",
        prescription_snapshot: { components: [{ key: "pull-1", name: "Pull up" }] },
      }),
    ],
    paideuo_session_templates: [
      fakeRecord("template0000001", {
        owner: "alice",
        name: "Strength",
        components: [{ key: "pull-1", name: "Pull up" }],
      }),
    ],
    paideuo_routines: [
      fakeRecord("routine00000001", {
        owner: "alice",
        name: "Pull routine",
        components: [{ key: "pull-1", name: "Pull up" }],
      }),
    ],
    paideuo_training_components: [
      fakeRecord("component000001", {
        owner: "alice",
        name: "Pull up",
        external_key: "pull-1",
        exercise_id: "",
        position: 1,
      }),
    ],
  };
  return {
    refs,
    findRecordsByFilter(table, filter, _sort, _limit, _offset, params = {}) {
      return (refs[table] ?? []).filter(
        (r) =>
          (params.owner == null || r.values.owner === params.owner) &&
          (params.id == null || r.id === params.id) &&
          (!filter.includes("exercise_id = ''") || !r.values.exercise_id) &&
          (!filter.includes("deleted = false") || !r.values.deleted),
      );
    },
    save() {},
    runInTransaction(callback) {
      const backup = Object.fromEntries(
        Object.entries(refs).map(([table, records]) => [
          table,
          records.map((record) => structuredClone(record.values)),
        ]),
      );
      try {
        return callback(this);
      } catch (error) {
        for (const [table, values] of Object.entries(backup)) {
          refs[table].forEach((record, i) => {
            record.values = values[i];
          });
        }
        throw error;
      }
    },
  };
};

test("validates complete exercise definitions and constrained equipment", () => {
  assert.deepEqual(
    exerciseFields({
      name: " Clean pull ",
      isLoaded: true,
      equipment: "barbell",
      instructions: "  Pull  ",
    }),
    {
      name: "Clean pull",
      is_loaded: true,
      equipment: "barbell",
      instructions: "Pull",
    },
  );
  assert.throws(() => exerciseFields({ name: "Clean pull" }), BadRequestError);
  assert.throws(
    () =>
      exerciseFields({
        name: "Clean pull",
        isLoaded: true,
        equipment: "machine",
      }),
    BadRequestError,
  );
});

test("owner cannot use other athlete's exercise identity", () => {
  const app = fixture();
  assert.doesNotThrow(() =>
    assertOwnedReferences(app, "alice", [{ exerciseId: "exercise0000001" }]),
  );
  assert.throws(
    () => assertOwnedReferences(app, "alice", [{ exerciseId: "exercise0000002" }]),
    NotFoundError,
  );
});

test("conversion previews sources separately and preserves completed workout sets", () => {
  const app = fixture();
  const candidates = preview(app, "alice");
  assert.deepEqual(
    new Set(candidates.map(({ kind }) => kind)),
    new Set(["scheduled", "template", "routine", "program"]),
  );
  assert.ok(candidates.every(({ name }) => name === "Pull up"));
  const result = convert(app, "alice", {
    exerciseId: "exercise0000001",
    selections: candidates.map(({ kind, resourceId, componentKey, name }) => ({
      kind,
      resourceId,
      componentKey,
      name,
    })),
  });
  assert.deepEqual(result, { updated: 4, exerciseId: "exercise0000001" });
  assert.equal(
    app.refs.paideuo_scheduled_sessions[0].values.prescription_snapshot.components[0].exerciseId,
    "exercise0000001",
  );
  assert.equal(
    app.refs.paideuo_scheduled_sessions[1].values.prescription_snapshot.components[0].exerciseId,
    undefined,
  );
  assert.equal(app.refs.paideuo_training_components[0].values.exercise_id, "exercise0000001");
  assert.equal(preview(app, "alice").length, 0);
});

test("conversion rejects changed names atomically and cannot link another owner", () => {
  const app = fixture();
  assert.throws(
    () =>
      convert(app, "alice", {
        exerciseId: "exercise0000001",
        selections: [
          {
            kind: "scheduled",
            resourceId: "session00000001",
            componentKey: "pull-1",
            name: "Pull up",
          },
          {
            kind: "template",
            resourceId: "template0000001",
            componentKey: "pull-1",
            name: "Wrong",
          },
        ],
      }),
    BadRequestError,
  );
  assert.equal(preview(app, "alice").length, 4);
  assert.throws(
    () =>
      convert(app, "alice", {
        exerciseId: "exercise0000001",
        selections: [
          {
            kind: "scheduled",
            resourceId: "session00000002",
            componentKey: "pull-1",
            name: "Pull up",
          },
        ],
      }),
    NotFoundError,
  );
});
