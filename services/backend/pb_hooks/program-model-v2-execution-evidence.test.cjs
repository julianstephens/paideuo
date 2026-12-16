/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectSessionEvidence } = require("./program-model-v2-execution-evidence.cjs");
const run = (sets = {}) => {
  const calls = [];
  const db = {
    findRecordsByFilter: (table, filter, sort, limit, offset, params) => {
      calls.push({ table, filter, sort, params });
      return sets[table] ?? [];
    },
  };
  return {
    result: inspectSessionEvidence({ db, sessionId: "session01", owner: "owner01" }),
    calls,
  };
};
const record = (id, fields = {}) => ({ id, getString: (name) => fields[name] ?? "" });
test("empty verified evidence families produce no barriers", () => {
  const { result, calls } = run();
  assert.deepEqual(result.barriers, []);
  assert.equal(calls.length, 5);
  assert.ok(
    calls.every(
      (c) => c.params.sessionId === "session01" && c.params.owner === "owner01" && c.sort === "id",
    ),
  );
  assert.ok(
    calls
      .filter((c) => c.table.includes("recordings") || c.table.includes("exercise_links"))
      .every((c) => c.filter.includes("owner =")),
  );
});
test("component results, health recordings, and measurement data become hard barriers", () => {
  const a = run({
    paideuo_workout_component_results: [
      record("component01", {
        strength_sets: JSON.stringify([{ reps: 3 }]),
        observation: JSON.stringify({ cue: "tired" }),
      }),
    ],
    paideuo_health_connect_recordings: [
      record("health01", {
        content_hash: "secret-hash",
        recording: "private heart rate data",
      }),
    ],
    paideuo_google_health_exercise_links: [
      record("link01", {
        exercise: "exercise01",
        state: "confirmed",
      }),
    ],
  });
  assert.deepEqual(
    a.result.barriers.map((x) => x.family),
    ["component_results", "google_health_exercise_link", "health_connect_recording"],
  );
  assert.ok(a.result.barriers.every((x) => x.severity === "hard"));
  assert.equal(a.result.fingerprintRows.length, 3);
  const serialized = JSON.stringify(a.result);
  assert.ok(serialized.includes("secret-hash"), "fingerprint rows must change with contents");
});
test("query failure is a blocker, not proof of absent evidence", () => {
  const db = {
    findRecordsByFilter: () => {
      throw new Error("table unavailable");
    },
  };
  assert.throws(
    () => inspectSessionEvidence({ db, sessionId: "a", owner: "b" }),
    /table unavailable/,
  );
});
test("fingerprints change when health or component evidence changes", () => {
  const a = run({
    paideuo_health_connect_recordings: [record("record01", { content_hash: "abc" })],
  });
  const b = run({
    paideuo_health_connect_recordings: [record("record01", { content_hash: "def" })],
  });
  assert.notDeepEqual(a.result.fingerprintRows, b.result.fingerprintRows);
});
