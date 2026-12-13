const assert = require("node:assert/strict");
const test = require("node:test");
global.BadRequestError = class extends Error {};
const { parseUnavailable } = require("./measurement-dispositions.cjs");
const snapshot = { components: [{ key: "a", targets: { requiredMeasurements: ["rpe"] } }] };
const value = { componentKey: "a", field: "rpe", reason: "Not recorded" };
test("unavailable dispositions require a unique configured field and reason", () => {
  assert.deepEqual(parseUnavailable([value], snapshot), [value]);
  assert.deepEqual(parseUnavailable([], snapshot), []);
  for (const invalid of [[value, value], [{ ...value, field: "load" }], [{ ...value, reason: "" }], [{ ...value, componentKey: "foreign" }]]) {
    assert.throws(() => parseUnavailable(invalid, snapshot));
  }
  assert.throws(() => parseUnavailable([value], { ...snapshot, optional: true }));
});
