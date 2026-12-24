/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("Google Health auto-sync advances past failing jobs and wraps back to retry them", () => {
  const source = readFileSync(path.join(__dirname, "google-health-auto-sync.js"), "utf8");
  const attempted = [];
  const logs = [];
  const modules = {
    "./google-health.js": { configuration: () => true },
    "./google-health-workout-check.js": {
      syncWorkout(_db, _owner, _session, id, onCommit) {
        attempted.push(id);
        if (id < "08") {
          onCommit();
          throw new Error("sensitive exception details");
        }
      },
    },
  };
  const jobs = Array.from({ length: 10 }, (_, index) => ({
    id: String(index).padStart(2, "0"),
    getInt: () => 1,
    getString: () => "record",
  }));
  const store = new Map();
  const db = {
    store: () => ({
      get: (key) => store.get(key),
      set: (key, value) => store.set(key, value),
      remove: (key) => store.delete(key),
    }),
    findRecordsByFilter: (_collection, _filter, _sort, limit, _offset, { id }) =>
      jobs.filter((job) => !id || job.id > id).slice(0, limit),
    findRecordById: () => ({ getString: () => "owner" }),
    logger: () => ({ error: (...args) => logs.push(args) }),
  };
  const tick = () => {
    const hookModule = { exports: {} };
    vm.runInNewContext(source, { module: hookModule, require: (name) => modules[name] });
    hookModule.exports.runDue(db);
  };

  tick();
  assert.deepEqual(
    attempted,
    jobs.slice(0, 8).map((job) => job.id),
  );
  assert.equal(logs.length, 8);
  assert.deepEqual(logs[0], [
    "Unable to process a Google Health automatic sync job",
    "jobId",
    "00",
    "stage",
    "commit",
  ]);
  tick();
  assert.deepEqual(attempted.slice(8), ["08", "09"]);
  tick();
  assert.equal(attempted[10], "00");
});
