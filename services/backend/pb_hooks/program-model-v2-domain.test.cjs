/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { validateModelGraph, serialize } = require("./program-model-v2-domain.cjs");
const sample = () => ({
  modelVersion: 2,
  programKey: "winter-gpp",
  cycles: [{ key: "micro-9", kind: "micro", durationDays: 9, revision: 1 }],
  relativeDays: [
    {
      cycleKey: "micro-9",
      dayIndex: 3,
      kind: "rest",
      protectedRest: true,
      recoveryAssignment: { kind: "reusable", protocolKey: "mobility" },
    },
    {
      cycleKey: "micro-9",
      dayIndex: 6,
      kind: "training",
      prescriptions: [
        { key: "primary", type: "workout" },
        { key: "supplemental", type: "workout" },
      ],
    },
  ],
  instances: [
    {
      key: "micro-9:1",
      cycleKey: "micro-9",
      ordinal: 1,
      startRelativeDay: 1,
      endRelativeDayExclusive: 10,
    },
  ],
  tracks: [
    {
      key: "primary",
      temporalBasis: "cycle_relative",
      scopeCycleKey: "micro-9",
      recurrence: { kind: "each_cycle_instance", dayIndices: [1, 2, 4, 6, 8] },
      schedulingPolicy: "sequential",
      range: { mode: "inherit" },
    },
    {
      key: "saturday",
      temporalBasis: "calendar_relative",
      recurrence: { kind: "weekly", weekdays: [6] },
      schedulingPolicy: "fixed",
      range: { mode: "inherit" },
      compositionRule: { kind: "explicit_host" },
    },
  ],
  contributions: [
    {
      trackKey: "primary",
      ruleKey: "day-6",
      ordinal: 1,
      cycleInstanceKey: "micro-9:1",
      relativeDayIndex: 6,
      prescriptionVersion: 1,
      prescriptionSnapshot: { title: "Climbing" },
    },
    {
      trackKey: "saturday",
      ruleKey: "strength",
      ordinal: 1,
      prescriptionVersion: 1,
      originalLocalDate: "2027-02-06",
      plannedLocalDate: "2027-02-06",
      prescriptionSnapshot: { title: "Strength + mobility" },
    },
  ],
});
const bad = (change, message) => {
  const model = sample();
  change(model);
  assert.throws(() => validateModelGraph(model), new RegExp(message));
};
test("nine-day microcycle, independent Saturday track, protected rest and two day prescriptions", () => {
  assert.equal(validateModelGraph(sample()), true);
});
test("five, seven, ten and fourteen-day cycles are not tied to weekdays", () => {
  for (const durationDays of [5, 7, 10, 14]) {
    const model = sample();
    model.cycles[0].durationDays = durationDays;
    model.relativeDays = [];
    model.tracks[0].recurrence.dayIndices = [1, 2, 4];
    model.instances[0].endRelativeDayExclusive = 1 + durationDays;
    model.contributions[0].relativeDayIndex = 4;
    assert.equal(validateModelGraph(model), true);
  }
});
test("rejects out-of-range relative days and duplicate days", () => {
  bad((x) => {
    x.relativeDays[0].dayIndex = 10;
  }, "relative day out of range");
  bad((x) => {
    x.relativeDays.push({ ...x.relativeDays[0] });
  }, "duplicates");
});
test("rejects protected rest training and disallowed scripts", () => {
  bad((x) => {
    x.relativeDays[0].prescriptions = [{ key: "bad", type: "workout" }];
  }, "protected rest");
  bad((x) => {
    x.tracks[0].prescriptionRules = [
      {
        key: "bad",
        version: 1,
        when: { dayIndex: 1 },
        snapshot: { title: "Test" },
        script: "something()",
      },
    ];
  }, "cannot contain scripting");
});
test("validates hierarchy and containment", () => {
  const x = sample();
  x.cycles.unshift({ key: "meso", kind: "meso", durationDays: 10 });
  x.cycles[1].parentKey = "meso";
  x.cycles[1].startOffsetDays = 2;
  assert.throws(() => validateModelGraph(x), /exceeds parent/);
  x.cycles[1].startOffsetDays = 1;
  assert.equal(validateModelGraph(x), true);
  x.cycles[0].parentKey = "micro-9";
  assert.throws(() => validateModelGraph(x), /nesting/);
});
test("validates track recurrence, range, and duplicate contribution identities", () => {
  bad((x) => {
    x.tracks[0].recurrence.dayIndices = [10];
  }, "out of range");
  bad((x) => {
    x.tracks[1].range = { mode: "explicit", startLocalDate: "2027-02-30" };
  }, "valid start");
  bad((x) => {
    x.tracks[1].range = {
      mode: "explicit",
      startLocalDate: "2027-05-01",
      endLocalDate: "2027-04-30",
    };
  }, "end before start");
  bad((x) => {
    x.contributions.push({ ...x.contributions[0] });
  }, "duplicates");
});
test("migration is additive, schema owner-scoped, and leaves historical sessions untouched", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../pb_migrations/1760000056_program_model_v2.js"),
    "utf8",
  );
  for (const name of [
    "cycles",
    "cycle_instances",
    "relative_days",
    "tracks",
    "contributions",
    "compositions",
    "composition_members",
    "revisions",
  ]) {
    assert.match(source, new RegExp(String.raw`create\s*\(\s*"` + name + `"`), name);
  }
  assert.match(source, /createRule:\s*null,\s*updateRule:\s*null,\s*deleteRule:\s*null/);
  assert.doesNotMatch(
    source,
    /DELETE FROM paideuo_scheduled_sessions|UPDATE paideuo_scheduled_sessions|DROP TABLE paideuo_/,
  );
  // All program-scoped V2 collections must allow an owner-checked program query.
  assert.match(
    source,
    /create\s*\(\s*"relative_days"\s*,\s*\[\s*relation\("program", programs, true\)/,
  );
  assert.match(
    source,
    /create\s*\(\s*"composition_members"\s*,\s*\[\s*relation\("program", programs, true\)/,
  );
});

test("V2 operation fingerprint canonicalization ignores object insertion order", () => {
  assert.equal(
    serialize({ b: { z: 2, a: 1 }, a: [{ y: 2, x: 1 }] }),
    serialize({ a: [{ x: 1, y: 2 }], b: { a: 1, z: 2 } }),
  );
});

test("typed V2 nested JSON shapes reject structurally invalid metadata", () => {
  bad((x) => {
    x.cycles[0].objectives = {};
  }, "cycle objectives must be an array");
  bad((x) => {
    x.cycles[0].boundaryOptions = [];
  }, "cycle boundary options must be an object");
  bad((x) => {
    x.tracks[0].prescriptionRules = {};
  }, "prescriptionRules must be an array");
  bad((x) => {
    x.tracks[1].compositionRule = ["ambiguous"];
  }, "composition rule must be an object");
  bad((x) => {
    x.tracks[1].exceptions = {};
  }, "track exceptions must be an array");
  bad((x) => {
    x.contributions[0].prescriptionSnapshot = "invalid";
  }, "prescription snapshot must be an object");
});
test("recovery preferred windows have valid civil times and enforcement", () => {
  const model = sample();
  model.relativeDays[0].recoveryAssignment.preferredWindow = {
    startLocalTime: "19:00",
    endLocalTime: "19:30",
    constraintLevel: "soft",
  };
  assert.equal(validateModelGraph(model), true);
  bad((x) => {
    x.relativeDays[0].recoveryAssignment.preferredWindow = {
      startLocalTime: "25:00",
      endLocalTime: "19:30",
      constraintLevel: "soft",
    };
  }, "invalid recovery preferred window");
  bad((x) => {
    x.relativeDays[0].recoveryAssignment.preferredWindow = {
      startLocalTime: "20:00",
      endLocalTime: "19:30",
    };
  }, "window end must follow start");
});

test("bounded elastic cycles require consistent limits that contain current duration", () => {
  const model = sample();
  model.cycles[0].boundaryPolicy = "bounded_elastic";
  model.cycles[0].boundaryOptions = { minDurationDays: 7, maxDurationDays: 11 };
  assert.equal(validateModelGraph(model), true);
  model.cycles[0].boundaryOptions = {};
  assert.throws(() => validateModelGraph(model), /bounded elastic cycle requires/);
  model.cycles[0].boundaryOptions = { minDurationDays: 10, maxDurationDays: 12 };
  assert.throws(() => validateModelGraph(model), /duration outside bounded elastic/);
});
