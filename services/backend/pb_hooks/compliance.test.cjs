/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");

global.__hooks = __dirname;

const compile = (filename) => {
  const result = new Module(filename);
  result.filename = filename;
  result.paths = Module._nodeModulePaths(path.dirname(filename));
  result._compile(fs.readFileSync(filename, "utf8"), filename);
  return result.exports;
};
const { calculate } = compile(path.join(__dirname, "compliance.js"));
const { progression } = compile(path.join(__dirname, "gpp-progression.js"));
const { rollup, sessionLoad } = compile(path.join(__dirname, "training-load.js"));

test("planned rest is excluded from adherence and training totals", () => {
  const total = calculate(
    [
      {
        status: "rest",
        scheduledDate: "2026-01-09",
        planned: 0,
        prescription: { kind: "rest", sessionType: "rest", components: [] },
      },
    ],
    "2026-01-10",
  );

  assert.equal(total.scheduled, 0);
  assert.equal(total.completed, 0);
  assert.equal(total.adherence, null);
  assert.equal(total.plannedMinutes, null);
});

test("optional-only weeks have activity without a required adherence rate", () => {
  const prescription = { optional: true };
  const total = calculate([
    { status: "completed", planned: 30, actual: 25, prescription },
    { status: "skipped", planned: 30, actual: null, prescription },
  ]);

  assert.deepEqual(total.required, { scheduled: 0, completed: 0, skipped: 0 });
  assert.equal(total.adherence, null);
  assert.equal(total.completed, 1);
  assert.equal(total.actualMinutes, 25);
});

test("optional sauna is excluded from aerobic minutes and session load", () => {
  const prescription = {
    plannedDurationMin: 75,
    components: [
      {
        key: "sauna",
        name: "Sauna",
        classification: "other",
        optional: true,
        durationMin: 15,
      },
    ],
  };
  const total = calculate(
    [
      {
        status: "completed",
        planned: 75,
        actual: 60,
        prescription,
        componentResults: [],
      },
    ],
    "2026-01-10",
  );

  assert.equal(total.plannedMinutes, 60);
  assert.equal(total.actualMinutes, 60);
  assert.equal(total.aerobicMinutes, null);
  assert.equal(sessionLoad({ actualDurationMin: 60, sessionRpe: 7 }, prescription), 420);
});

test("required and legacy components are counted regardless of name", () => {
  for (const flags of [{ optional: false }, {}]) {
    const prescription = {
      components: [
        { ...flags, key: "sauna", name: "Sauna", classification: "aerobic", durationMin: 15 },
        { optional: true, durationMin: 10 },
        { optional: true, durationMin: 5 },
      ],
    };
    const completion = { actualDurationMin: 60, sessionRpe: 7 };
    const session = {
      status: "completed",
      completed: true,
      scheduledDate: "2026-01-05",
      sessionType: "conditioning",
      planned: 75,
      plannedMinutes: 75,
      actual: 60,
      prescription,
      completion,
      componentResults: [{ componentKey: "sauna", durationMin: 15 }],
    };
    const total = calculate([session]);
    assert.equal(total.plannedMinutes, 60);
    assert.equal(total.actualMinutes, 60);
    assert.equal(total.aerobicMinutes, 15);
    const load = rollup([session], session.scheduledDate, 1).weeks[0].totals.all;
    assert.equal(load.plannedMinutes, 60);
    assert.equal(load.actualMinutes, 60);
    assert.equal(load.load, 420);
  }
});

test("aerobic totals exclude missing component outcomes and aggregate by modality", () => {
  const sessions = [
    {
      status: "completed",
      scheduledDate: "2026-01-06",
      planned: 45,
      actual: 45,
      plannedIntensity: "moderate",
      prescription: {
        components: [
          { key: "run", name: "Run/walk", classification: "aerobic" },
          { key: "mobility", name: "Mobility", classification: "mobility" },
          { key: "missing", name: "Cycle", classification: "aerobic" },
        ],
      },
      componentResults: [
        {
          componentKey: "run",
          durationMin: 15,
          runningMin: 10,
          walkingMin: 5,
          aerobicModality: "run/walk",
        },
        { componentKey: "mobility", durationMin: 20 },
      ],
    },
  ];

  const total = calculate(sessions, "2026-01-10");
  assert.equal(total.aerobicMinutes, 15);
  assert.deepEqual(total.aerobicByModality, { "run/walk": 15 });
  assert.deepEqual(total.aerobicCoverage, { measured: 1, specified: 2 });
});

test("a later missing aerobic result does not add minutes or measured coverage", () => {
  const session = {
    status: "completed",
    planned: null,
    actual: null,
    prescription: { components: [{ key: "run", classification: "aerobic" }] },
  };
  const measured = { ...session, componentResults: [{ componentKey: "run", runningMin: 0 }] };
  const total = calculate([measured, session]);
  assert.equal(total.aerobicMinutes, 0);
  assert.equal(total.actualRunningMinutes, 0);
  assert.equal(total.actualWalkingMinutes, null);
  assert.deepEqual(total.aerobicCoverage, { measured: 1, specified: 2 });
  assert.equal(calculate([session]).aerobicMinutes, null);
});

test("GPP progression exposes generic planned and recorded outcomes", () => {
  const review = progression([
    {
      id: "session-1",
      scheduledDate: "2026-01-06",
      status: "completed",
      prescription: {
        title: "General preparation",
        components: [
          {
            key: "jog",
            name: "Jogging intervals",
            classification: "aerobic",
            targets: { work_seconds: 300, repetitions: 2 },
          },
          {
            key: "squat",
            name: "Front squat",
            classification: "strength",
            targets: {
              load: { value: 80, unit: "kg" },
              sets: 3,
              reps: "5",
              intensity: { value: 7, scale: "RPE" },
            },
          },
          {
            key: "circuit",
            name: "Conditioning circuit",
            classification: "other",
            targets: { repetitions: 4 },
          },
        ],
      },
      componentResults: [
        {
          componentKey: "jog",
          durationMin: 12,
          continuousBoutMin: 6,
          aerobicModality: "running",
        },
        {
          componentKey: "squat",
          load: { value: 75, unit: "kg" },
          sets: 3,
          reps: "5",
          rpe: 7,
        },
        { componentKey: "circuit", rounds: 3 },
      ],
    },
  ]);

  assert.equal(review.jogging[0].plannedBoutMin, 5);
  assert.equal(review.jogging[0].actualBoutMin, 6);
  assert.equal(review.frontSquat[0].plannedLoad.value, 80);
  assert.equal(review.frontSquat[0].actualLoad.value, 75);
  assert.equal(review.circuits[0].plannedRounds, 4);
  assert.equal(review.circuits[0].actualRounds, 3);
  assert.equal(review.aerobicByModality.running, 12);
  assert.equal(review.aerobicCoverage.measured, 1);
  assert.deepEqual(review.sourceSessions, [
    {
      id: "session-1",
      date: "2026-01-06",
      title: "General preparation",
      status: "completed",
    },
  ]);
});

test("overdue required work counts against adherence without becoming skipped", () => {
  const today = "2026-12-10";
  const workout = (status, scheduledDate, optional = false) => ({
    status,
    scheduledDate,
    planned: 30,
    actual: status === "completed" ? 30 : null,
    prescription: { optional },
  });
  const sessions = [
    workout("completed", "2026-12-08"),
    workout("planned", "2026-12-09"),
    workout("planned", "2026-12-09", true),
    workout("planned", today),
  ];
  const unresolved = calculate(sessions, today);
  assert.equal(unresolved.unresolved, 2);
  assert.equal(unresolved.required.skipped, 0);
  assert.equal(unresolved.adherence, 0.5);
  sessions[1].status = "skipped";
  const resolved = calculate(sessions, today);
  assert.equal(resolved.unresolved, 1);
  assert.equal(resolved.required.skipped, 1);
  assert.equal(resolved.adherence, 0.5);
});
