/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const test = require("node:test");
global.BadRequestError = class extends Error {};
const { parseUnavailable } = require("./measurement-dispositions.cjs");
const { parseSessionMeasurements } = require("./session-measurements.cjs");
const snapshot = {
  requiredMeasurements: ["rpe"],
  components: [{ key: "a", targets: { requiredMeasurements: ["rpe"] } }],
};
const value = {
  measurement: { scope: "component", componentKey: "a", field: "rpe" },
  reason: "Not recorded",
};
const session = { measurement: { scope: "session", field: "rpe" }, reason: "Not recorded" };
test("session and component measurements have independent identities", () => {
  assert.deepEqual(parseUnavailable([value, session], snapshot), [value, session]);
  assert.deepEqual(parseUnavailable([], snapshot), []);
  for (const invalid of [
    [value, value],
    [{ ...value, reason: "" }],
    [{ ...value, measurement: { ...value.measurement, componentKey: "foreign" } }],
    [{ ...session, measurement: { ...session.measurement, field: "duration" } }],
  ])
    assert.throws(() => parseUnavailable(invalid, snapshot));
  assert.throws(() => parseUnavailable([value], { ...snapshot, optional: true }));
});
test("session requirements validate without components", () => {
  assert.deepEqual(parseSessionMeasurements(["rpe", "duration"]), ["duration", "rpe"]);
  for (const value of [["load"], ["rpe", "rpe"], "rpe", null])
    assert.throws(() => parseSessionMeasurements(value));
});
