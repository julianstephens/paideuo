/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const test = require("node:test");

test("sampling schedules follow the selected protocol and honor work intervals", async () => {
  const { samplingCues, workOffsetSeconds } =
    await import("../../src/features/calendar/aerobicMeasurements.ts");
  const component = {
    targets: {
      segments: [
        { type: "warmup", duration_seconds: 300 },
        ...Array.from({ length: 4 }, () => [
          { type: "work", duration_seconds: 240 },
          { type: "recovery", duration_seconds: 180 },
        ]).flat(),
      ],
    },
  };
  const cues = samplingCues({ kind: "cycling_4x4" }, component, 0);
  assert.equal(workOffsetSeconds(component), 300);
  assert.equal(cues.length, 16);
  assert.deepEqual(
    cues.slice(0, 5).map(({ seconds }) => seconds),
    [60, 120, 180, 240, 480],
  );
  assert.ok(cues.every(({ talk }) => !talk));

  const benchmark = samplingCues({ kind: "cycling_benchmark" }, {}, 900);
  assert.deepEqual(
    benchmark.filter(({ power }) => power).map(({ seconds }) => seconds),
    [180, 360, 540, 720, 900],
  );
  assert.deepEqual(
    benchmark.filter(({ talk }) => talk).map(({ seconds }) => seconds),
    [300, 600, 900],
  );
  assert.equal(benchmark.filter(({ seconds }) => seconds === 900).length, 1);
  assert.equal(samplingCues({ kind: "cycling_continuous" }, {}, 0)[0].seconds, 300);
  assert.equal(samplingCues({ kind: "cycling_endurance" }, {}, 0)[0].seconds, 600);
  assert.equal(samplingCues({ kind: "walking", intervalMinutes: 5 }, {}, 0)[0].seconds, 300);
  assert.equal(samplingCues({ kind: "walking" }, {}, 0)[0].seconds, 600);
  assert.deepEqual(samplingCues({ kind: "run_walk" }, {}, 600), []);
});
