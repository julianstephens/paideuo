/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

// PocketBase hooks are CommonJS, but Node treats .js as ESM in this repository.
const filename = path.join(__dirname, "strength-load-history.js");
const hook = new Module(filename, module);
hook.filename = filename;
hook.paths = Module._nodeModulePaths(__dirname);
hook._compile(fs.readFileSync(filename, "utf8"), filename);
const { latestLoggedLoad, canonicalExercise } = hook.exports;

const history = (id, date, name, strengthSets, componentKey = "session-key") => ({
  componentKey,
  strengthSets,
  session: {
    id,
    date,
    prescription: { components: [{ key: componentKey, name, classification: "strength" }] },
  },
});

test("returns last performed load, not prescribed weight or maximum weight", () => {
  const rows = [
    history("latest", "2026-12-08", "Weighted pull-up", [
      { setNumber: 1, load: { value: 10, unit: "kg" }, recordedAt: 100 },
      { setNumber: 2, load: { value: 15, unit: "kg" }, recordedAt: 110 },
      { setNumber: 3, load: { value: 12.5, unit: "kg" }, reps: "4", recordedAt: 120 },
    ]),
    history("older", "2026-12-01", "Weighted pull-up", [
      { setNumber: 1, load: { value: 30, unit: "lb" }, recordedAt: 90 },
    ]),
  ];
  assert.deepEqual(latestLoggedLoad(rows, "weighted  PULL-up", "today"), {
    date: "2026-12-08",
    exerciseName: "Weighted pull-up",
    setNumber: 3,
    load: { value: 12.5, unit: "kg" },
    reps: "4",
  });
  assert.equal(canonicalExercise(" Weighted   Pull-up "), "weighted pull-up");
});

test("skips current session, unrelated exercises and missing loads", () => {
  const rows = [
    history("current", "2026-12-09", "Squat", [{ setNumber: 1, load: { value: 75, unit: "kg" } }]),
    history("noload", "2026-12-08", "Squat", [{ setNumber: 1, load: null }]),
    history("other", "2026-12-07", "Front squat", [
      { setNumber: 1, load: { value: 120, unit: "kg" } },
    ]),
    history("older", "2026-12-01", "Squat", [{ setNumber: 2, load: { value: 100, unit: "lb" } }]),
  ];
  assert.equal(latestLoggedLoad(rows, "Squat", "current").load.unit, "lb");
  assert.equal(latestLoggedLoad(rows, "Bench press", "current"), null);
});

test("does not match a different component key in a session", () => {
  const row = history("old", "2026-12-01", "Squat", [
    { setNumber: 1, load: { value: 10, unit: "kg" } },
  ]);
  row.componentKey = "other";
  assert.equal(latestLoggedLoad([row], "Squat"), null);
});

test("legacy name lookup never borrows load from a linked exercise variant", () => {
  const linked = history("linked", "2026-12-08", "Pull-up", [
    { setNumber: 1, load: { value: 20, unit: "kg" } },
  ]);
  linked.session.prescription.components[0].exerciseId = "weighted";
  assert.equal(latestLoggedLoad([linked], "Pull-up"), null);
  assert.equal(latestLoggedLoad([linked], "Pull-up", null, "unweighted"), null);
  assert.equal(latestLoggedLoad([linked], "Pull-up", null, "weighted").load.value, 20);
});

test("verified V2 sets supersede migrated rows and share chronological history with V1", () => {
  const { mergeCompletedHistory } = hook.exports;
  const old = history("old", "2027-01-01", "Squat", [
    { setNumber: 1, load: { value: 40, unit: "kg" } },
  ]);
  const stale = history("new", "2027-01-02", "Squat", [
    { setNumber: 1, load: { value: 99, unit: "kg" } },
  ]);
  const completed = {
    id: "v2-runtime:new",
    scheduledDate: "2027-01-02",
    prescription: stale.session.prescription,
    completion: { completedDate: "2027-01-02" },
    componentResults: [
      {
        componentKey: "session-key",
        strengthSets: [{ setNumber: 2, load: { value: 50, unit: "kg" } }],
      },
    ],
  };
  const rows = mergeCompletedHistory([old, stale], [completed]);
  assert.equal(rows.length, 2);
  assert.equal(latestLoggedLoad(rows, "Squat").load.value, 50);
  assert.equal(latestLoggedLoad(rows, "Squat", "v2-runtime:new").load.value, 40);
});
