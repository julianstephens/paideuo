/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const test = require("node:test");

test("heart-rate section summaries use full samples and half-open timing windows", async () => {
  const { sectionHeartRates, recordingSections } =
    await import("../../../apps/web/src/features/calendar/heart-rate-trace.ts");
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
    await import("../../../apps/web/src/features/calendar/heart-rate-trace.ts");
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
    await import("../../../apps/web/src/features/calendar/heart-rate-trace.ts");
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

test("component offsets preserve milliseconds and anchor to the recording basis", async () => {
  const { componentSections, formatRangeOffset, parseRangeOffset, sameRecordingBasis } =
    await import("../../../apps/web/src/features/calendar/heart-rate-trace.ts");
  assert.equal(formatRangeOffset(125067), "2:05.067");
  assert.equal(parseRangeOffset("2:05.067"), 125067);
  assert.equal(parseRangeOffset("0:00"), 0);
  assert.equal(parseRangeOffset("0:60"), null);
  assert.equal(parseRangeOffset("-1:05"), null);
  assert.equal(parseRangeOffset("0:00.0001"), null);
  const basis = { startedAt: 10000, stoppedAt: 35000, exerciseId: "run" };
  const state = {
    basis,
    components: [{ key: "work", name: "Work" }],
    saved: {
      ranges: [
        { componentKey: "work", startOffsetMs: 1000, endOffsetMs: 3000 },
        { componentKey: "work", startOffsetMs: 8000, endOffsetMs: 11000 },
      ],
    },
  };
  assert.deepEqual(componentSections(state), [
    { label: "Work", startedAt: 11000, stoppedAt: 13000 },
    { label: "Work", startedAt: 18000, stoppedAt: 21000 },
  ]);
  assert.equal(sameRecordingBasis(basis, { ...basis, syncedAt: 45000 }), true);
  assert.equal(sameRecordingBasis(basis, { ...basis, exerciseId: "another" }), false);
});

test("coverage clips short sample pairs and ignores gaps and isolated readings", async () => {
  const { sectionHeartRates } =
    await import("../../../apps/web/src/features/calendar/heart-rate-trace.ts");
  const sections = [
    { label: "Work", startedAt: 1000, stoppedAt: 4000 },
    { label: "Cooldown", startedAt: 4000, stoppedAt: 12000 },
    { label: "Break", startedAt: 12000, stoppedAt: 16000 },
  ];
  const samples = [
    [0, 90],
    [2000, 125],
    [4000, 132],
    [11000, 145],
  ];
  const result = sectionHeartRates(samples, sections);
  assert.deepEqual(
    result.map(({ coverage }) => coverage),
    [1, 0, 0],
  );
  assert.deepEqual(
    result.map(({ stats }) => stats?.count),
    [1, 2, undefined],
  );
  const sparse = sectionHeartRates(
    [
      [1100, 99],
      [1600, 120],
    ],
    sections,
  );
  assert.equal(sparse[0].coverage, 1 / 6);
});

test("nearest heart rate respects gaps and keeps the earlier reading on a tie", async () => {
  const { nearestHeartRate } =
    await import("../../../apps/web/src/features/calendar/heart-rate-trace.ts");
  const samples = [
    [10000, 110],
    [14000, 120],
    [30000, 130],
  ];
  assert.equal(nearestHeartRate(samples, 12000), 110);
  assert.equal(nearestHeartRate(samples, 13000), 120);
  assert.equal(nearestHeartRate(samples, 22000), null);
  assert.equal(nearestHeartRate(samples, 25000), 130);
  assert.equal(nearestHeartRate([], 10000), null);
});
