/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const test = require("node:test");
const { reachedCueRequirements } = require("./required-cues.cjs");
test("cue opportunities depend on actual execution, not prescription duration", () => {
  const component = {
    key: "bike",
    durationMin: 40,
    samplingProtocol: { kind: "cycling_endurance", requiredCueMeasurements: ["watts", "talk"] },
  };
  assert.equal(reachedCueRequirements(component, {}, { durationMin: 25 }).length, 4);
  assert.deepEqual(reachedCueRequirements(component, {}, null), []);
  assert.equal(
    reachedCueRequirements(
      component,
      {
        timing: {
          sections: [
            { target: { kind: "component", key: "bike" }, startedAt: 1000, stoppedAt: 601000 },
          ],
        },
      },
      { durationMin: 25 },
    ).length,
    2,
  );
});
test("protocol field cadence and boundaries", () => {
  const cases = [
    ["cycling_continuous", ["watts", "talk"], 11, 4],
    ["cycling_endurance", ["watts", "talk"], 25, 4],
    ["cycling_benchmark", ["watts", "talk"], 10, 5],
    ["walking", ["talk"], 21, 2],
    ["walking_intervals", ["talk"], 3, 2],
    ["cycling_4x4", ["watts"], 1, 1],
    ["run_walk", [], 30, 0],
  ];
  for (const [kind, requiredCueMeasurements, durationMin, expected] of cases) {
    const component = {
      key: "a",
      samplingProtocol: { kind, requiredCueMeasurements },
      targets: { repetitions: 2, work_seconds: 120, rest_seconds: 60 },
    };
    assert.equal(reachedCueRequirements(component, {}, { durationMin }).length, expected, kind);
  }
});
