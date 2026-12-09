/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

// PocketBase hook files use CommonJS at runtime, while Node treats .js as ESM
// because the repository package.json declares "type": "module".
const filename = path.join(__dirname, "health-recording-selection.js");
const hook = new Module(filename, module);
hook.filename = filename;
hook.paths = Module._nodeModulePaths(__dirname);
hook._compile(fs.readFileSync(filename, "utf8"), filename);
const { select, stale } = hook.exports;

const current = { startedAt: 1000, stoppedAt: 2000 };
const local = { provider: "health-connect", startedAt: 1000, stoppedAt: 2000 };
const cloud = { provider: "google-health", startedAt: 1000, stoppedAt: 2000 };
const oldLocal = { ...local, stoppedAt: 1900 };
const oldCloud = { ...cloud, startedAt: 900 };

test("fresh cloud beats stale Health Connect", () => {
  assert.deepEqual(select(oldLocal, cloud, current), { recording: cloud, stale: false });
});

test("fresh Health Connect beats stale cloud", () => {
  assert.deepEqual(select(local, oldCloud, current), { recording: local, stale: false });
});

test("fresh Health Connect wins when both sources match the workout", () => {
  assert.deepEqual(select(local, cloud, current), { recording: local, stale: false });
});

test("a stale recording remains readable and explicitly marked stale", () => {
  assert.deepEqual(select(oldLocal, oldCloud, current), { recording: oldLocal, stale: true });
  assert.deepEqual(select(null, oldCloud, current), { recording: oldCloud, stale: true });
});

test("ineligible or missing timing makes any saved recording stale", () => {
  assert.equal(stale(local, null), true);
  assert.deepEqual(select(local, cloud, null), { recording: local, stale: true });
  assert.equal(select(null, null, current), null);
});

test("single fresh provider remains readable without the other connection", () => {
  assert.deepEqual(select(null, cloud, current), { recording: cloud, stale: false });
  assert.deepEqual(select(local, null, current), { recording: local, stale: false });
});
