/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const test = require("node:test");

test("heart-rate section summaries use full samples and half-open timing windows", async () => {
  const { sectionHeartRates, recordingSections } =
    await import("../../src/features/calendar/heart-rate-trace.ts");
  const sections = [
    { label: "Warm-up", startedAt: 1000, stoppedAt: 2000 },
    { label: "Work", startedAt: 2000, stoppedAt: 3000 },
    { label: "Cooldown", startedAt: 5000, stoppedAt: 6000 },
  ];
  const recording = { stale: false, startedAt: 0, stoppedAt: 7000 };
  const timing = { startedAt: 0, stoppedAt: 7000, sections };
  const samples = [
    [500, 199],
    [1000, 100],
    [1500, 120],
    [2000, 140],
    [3000, 200],
    [6000, 90],
  ];
  assert.deepEqual(
    sectionHeartRates(samples, recordingSections(recording, timing)).map(({ stats }) => stats),
    [{ count: 2, average: 110, peak: 120 }, { count: 1, average: 140, peak: 140 }, null],
  );
  assert.deepEqual(recordingSections({ ...recording, stale: true }, timing), []);
  assert.deepEqual(recordingSections(recording, { ...timing, stoppedAt: 8000 }), []);
  assert.deepEqual(recordingSections(recording), []);
});

test("heart-rate trace retains bucket extrema, gaps, and isolated readings", async () => {
  const { heartRateTrace, summarizeHeartRate } =
    await import("../../src/features/calendar/heart-rate-trace.ts");
  const start = 1000;
  const stop = start + 3600000;
  const samples = [
    [start, 100],
    [1200, 115],
    [1300, 70],
    [1500, 190],
    [1600, 110],
    [8900, 99],
  ];
  const trace = heartRateTrace(samples, start, stop);
  assert.deepEqual(
    trace.map(({ bpm }) => bpm),
    [100, 70, 190, 110, null, 99],
  );
  assert.equal(trace.at(-1).isolated, true);
  assert.equal(trace.at(-2).elapsed, 4250);
  assert.deepEqual(summarizeHeartRate(samples, start, stop), {
    count: 6,
    average: 114,
    peak: 190,
  });
  assert.deepEqual(
    heartRateTrace(
      [
        [start, 100],
        [start + 5000, 101],
      ],
      start,
      stop,
    ).map(({ bpm }) => bpm),
    [100, 101],
  );
});

test("heart-rate source selection prefers the largest series and breaks ties by order", async () => {
  const { defaultHeartRateSource } =
    await import("../../src/features/calendar/heart-rate-trace.ts");
  assert.equal(
    defaultHeartRateSource([
      { samples: [[1, 100]] },
      {
        samples: [
          [1, 130],
          [2, 135],
        ],
      },
      {
        samples: [
          [1, 120],
          [2, 125],
        ],
      },
    ]),
    1,
  );
});
