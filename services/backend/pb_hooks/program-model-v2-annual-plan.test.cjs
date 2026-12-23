/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { project } = require("./program-model-v2-annual-plan.cjs");
test("annual projection retains arbitrary cross-year cycles, original ordinal, rest and unique executions", () => {
  const make = (key, startLocalDate, endLocalDate, length) => ({
    key,
    phaseKey: "base",
    phaseName: "Base",
    startLocalDate,
    endLocalDate,
    days: Array.from({ length }, (_, i) => ({ protectedRest: i === 2 })),
    assignments: [
      { executionId: key + "-workout", trackName: "Strength" },
      { executionId: key + "-workout", trackName: "Climbing" },
    ],
  });
  const workspace = {
    programId: "program",
    anchor: { startLocalDate: "2026-12-18", endLocalDate: "2027-01-04" },
    cycles: [
      make("one", "2026-12-18", "2026-12-26", 9),
      make("two", "2026-12-27", "2027-01-04", 9),
    ],
  };
  const result = project(workspace, "Capacity", "2027-01-01", "2027-12-31");
  assert.deepEqual(result.cycles, [
    {
      id: "two",
      phaseId: "base",
      phaseName: "Base",
      ordinal: 2,
      start: "2026-12-27",
      end: "2027-01-04",
      dayCount: 9,
      protectedRestDays: 1,
      trackNames: ["Climbing", "Strength"],
      executionCount: 1,
    },
  ]);
  assert.equal(project(workspace, "Capacity", "2028-01-01", "2028-12-31"), null);
});
