/* oxlint-disable import/no-commonjs */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { group } = require("./program-model-v2-analysis-periods.cjs");
global.ApiError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
const ws = {
  anchor: { startLocalDate: "2027-01-01", endLocalDate: "2027-01-18" },
  cycles: [
    {
      key: "one",
      phaseKey: "phase",
      phaseName: "Capacity",
      startLocalDate: "2027-01-01",
      endLocalDate: "2027-01-09",
    },
    {
      key: "two",
      phaseKey: "phase",
      phaseName: "Capacity",
      startLocalDate: "2027-01-10",
      endLocalDate: "2027-01-18",
    },
  ],
};
test("native analysis uses actual cycle boundaries and counts composed execution once", () => {
  const composed = { id: "one", scheduledDate: "2027-01-09", contributors: ["a", "b"] };
  const next = { id: "two", scheduledDate: "2027-01-10" };
  const result = group(ws, [composed, next]);
  assert.equal(result.blocks.length, 1);
  assert.deepEqual(result.blocks[0].window, { start: "2027-01-01", end: "2027-01-18" });
  assert.deepEqual(result.blocks[0].sessions, [composed, next]);
  assert.deepEqual(
    result.blocks[0].cycles.map((x) => x.sessions),
    [[composed], [next]],
  );
  assert.throws(() => group(ws, [composed, composed]), /reconciliation/);
  assert.throws(
    () => group(ws, [{ id: "outside", scheduledDate: "2027-01-19" }]),
    /reconciliation/,
  );
});
