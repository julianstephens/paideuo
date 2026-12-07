/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const test = require("node:test");

test("sampling schedules follow the selected protocol and honor work intervals", async () => {
  const { samplingCues, workOffsetSeconds } =
    await import("../../../apps/web/src/features/calendar/aerobicMeasurements.ts");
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

test("shortened cycling sets and uphill work/recovery use structured prescriptions", async () => {
  const { samplingCues } =
    await import("../../../apps/web/src/features/calendar/aerobicMeasurements.ts");
  const { parseLogs } = require("./aerobic-measurements.cjs");
  global.BadRequestError = class BadRequestError extends Error {};
  const cycling = { kind: "cycling_4x4" };
  for (const [repetitions, minutes] of [
    [4, 2],
    [4, 3],
    [3, 3],
  ]) {
    const component = {
      key: "cycle",
      classification: "aerobic",
      targets: { repetitions, work_seconds: minutes * 60, rest_seconds: 180 },
    };
    const cues = samplingCues(cycling, component, 0);
    assert.equal(cues.length, repetitions * minutes);
    assert.equal(cues.at(-1).bout, repetitions);
    assert.equal(cues.at(-1).minute, minutes);
    const samples = cues.map(({ seconds, bout, minute }) => ({
      elapsedSeconds: seconds,
      bout,
      minute,
      watts: 90,
    }));
    assert.equal(
      parseLogs([{ componentKey: "cycle", protocol: cycling, samples }], [component])[0].samples
        .length,
      cues.length,
    );
    assert.throws(
      () =>
        parseLogs(
          [
            {
              componentKey: "cycle",
              protocol: cycling,
              samples: [{ ...samples.at(-1), minute: minutes + 1 }],
            },
          ],
          [component],
        ),
      /interval minute/i,
    );
  }
  const walking = { kind: "walking_intervals" };
  const component = {
    key: "hill",
    classification: "aerobic",
    targets: { repetitions: 2, work_seconds: 180, rest_seconds: 180 },
  };
  const cues = samplingCues(walking, component, 0);
  assert.deepEqual(
    cues.map(({ seconds, bout, phase }) => [seconds, bout, phase]),
    [
      [180, 1, "work"],
      [360, 1, "recovery"],
      [540, 2, "work"],
    ],
  );
  const samples = cues.map(({ seconds, bout, phase }) => ({
    elapsedSeconds: seconds,
    bout,
    phase,
    talk: "POS",
  }));
  assert.deepEqual(
    parseLogs([{ componentKey: "hill", protocol: walking, samples }], [component])[0].samples.map(
      ({ phase }) => phase,
    ),
    ["work", "recovery", "work"],
  );
  delete global.BadRequestError;
});

test("completion accepts sparse interval observations in later bouts", () => {
  const { parseLogs } = require("./aerobic-measurements.cjs");
  const cycling = { key: "cycle", classification: "aerobic" };
  const walking = { key: "hill", classification: "aerobic" };
  const [bikeLog, hillLog] = parseLogs(
    [
      {
        componentKey: cycling.key,
        protocol: { kind: "cycling_4x4" },
        samples: [{ elapsedSeconds: 900, bout: 3, minute: 1, watts: 0 }],
      },
      {
        componentKey: walking.key,
        protocol: { kind: "walking_intervals" },
        samples: [{ elapsedSeconds: 720, bout: 2, phase: "work", talk: "EQ" }],
      },
    ],
    [cycling, walking],
  );
  assert.equal(bikeLog.samples.length, 1);
  assert.equal(bikeLog.samples[0].watts, 0);
  assert.equal(bikeLog.samples[0].bout, 3);
  assert.equal(hillLog.samples.length, 1);
  assert.equal(hillLog.samples[0].phase, "work");
  assert.deepEqual(parseLogs([], [cycling, walking]), []);
});

test("saving a second minute keeps both watts readings and updates shared interval settings", async () => {
  const { saveObservationSamples } =
    await import("../../../apps/web/src/features/calendar/aerobicMeasurements.ts");
  const { parseLogs } = require("./aerobic-measurements.cjs");
  const log = {
    componentKey: "bike",
    protocol: { kind: "cycling_4x4" },
    samples: [
      { elapsedSeconds: 60, bout: 1, minute: 1, watts: 60, rpm: 95, resistance: 5 },
      { elapsedSeconds: 480, bout: 2, minute: 1, watts: 70, rpm: 90, resistance: 7 },
    ],
  };
  const entry = {
    componentKey: "bike",
    kind: "cycling_4x4",
    sample: { elapsedSeconds: 120, bout: 1, minute: 2, watts: 63, rpm: 100, resistance: 6 },
  };
  const samples = saveObservationSamples(log, entry);
  const [saved] = parseLogs([{ ...log, samples }], [{ key: "bike", classification: "aerobic" }]);
  assert.deepEqual(
    saved.samples.map(({ bout, minute, watts, rpm, resistance }) => [
      bout,
      minute,
      watts,
      rpm,
      resistance,
    ]),
    [
      [1, 1, 60, 100, 6],
      [1, 2, 63, null, null],
      [2, 1, 70, 90, 7],
    ],
  );

  const updated = saveObservationSamples(log, {
    ...entry,
    sample: { elapsedSeconds: 120, bout: 1, rpm: 100 },
  });
  assert.equal(updated.length, 2);
  assert.equal(updated[0].rpm, 100);
  assert.equal(updated[0].resistance, 5);
  assert.equal(log.samples[0].rpm, 95);
});
