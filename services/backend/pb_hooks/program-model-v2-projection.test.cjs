/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  projectSchedule,
  addCivilDays,
  daysBetween,
  weekday,
} = require("./program-model-v2-projection.cjs");

const modelFor = (duration, count) => ({
  modelVersion: 2,
  programKey: "winter-gpp",
  cycles: [{ key: "main", kind: "micro", durationDays: duration }],
  instances: Array.from({ length: count }, (_, k) => ({
    key: "main:" + (k + 1),
    cycleKey: "main",
    ordinal: k + 1,
    startRelativeDay: duration * k + 1,
    endRelativeDayExclusive: duration * (k + 1) + 1,
  })),
  tracks: [
    {
      key: "main-climb",
      scopeCycleKey: "main",
      temporalBasis: "cycle_relative",
      recurrence: { kind: "each_cycle_instance", dayIndices: [1, Math.min(4, duration)] },
    },
    {
      key: "sat-mobility",
      temporalBasis: "calendar_relative",
      recurrence: { kind: "weekly", weekdays: [6] },
    },
  ],
});
const programFor = (endLocalDate, startLocalDate = "2027-01-01") => ({
  key: "winter-gpp",
  startLocalDate,
  endLocalDate,
  timezone: "America/New_York",
});
const run = (duration, count, start = "2027-01-01") => {
  const model = modelFor(duration, count);
  const program = programFor(addCivilDays(start, duration * count - 1), start);
  return projectSchedule({ program, model });
};

test("arbitrary cycle lengths drift without a seven-day weekday assumption", () => {
  for (const duration of [5, 7, 9, 10, 14]) {
    const plan = run(duration, 3);
    const climbing = plan.occurrences.filter((x) => x.trackKey === "main-climb");
    assert.equal(climbing.length, 6);
    assert.deepEqual(
      climbing.filter((x) => x.relativeDayIndex === 1).map((x) => x.plannedLocalDate),
      [0, 1, 2].map((x) => addCivilDays("2027-01-01", duration * x)),
    );
    assert.equal(plan.conflicts.length, 0);
  }
});
test("Saturday supplement stays calendar-fixed while nine-day climbing shifts", () => {
  const plan = run(9, 3);
  const supplement = plan.occurrences.filter((x) => x.trackKey === "sat-mobility");
  assert.deepEqual(
    supplement.map((x) => x.plannedLocalDate),
    ["2027-01-02", "2027-01-09", "2027-01-16", "2027-01-23"],
  );
  assert.ok(
    plan.occurrences.some(
      (x) => x.trackKey === "main-climb" && x.plannedLocalDate === "2027-01-10",
    ),
  );
  assert.ok(supplement.every((x) => x.schedulingPolicy === "fixed"));
});
test("projection is pure, stable and does not auto-reschedule sequential tracks", () => {
  const model = modelFor(9, 2);
  model.tracks[0].schedulingPolicy = "sequential";
  const copy = JSON.stringify(model);
  const program = programFor("2027-01-18");
  const first = projectSchedule({ program, model });
  const second = projectSchedule({ program, model });
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(model), copy);
  assert.ok(
    first.occurrences
      .filter((x) => x.trackKey === "main-climb")
      .every(
        (x) =>
          x.originalLocalDate === x.plannedLocalDate &&
          x.schedulingPolicy === "sequential" &&
          x.status === "proposed",
      ),
  );
});
test("DST transitions and leap days use civil day arithmetic, not 24 local-hour instants", () => {
  assert.equal(addCivilDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addCivilDays("2028-02-29", 1), "2028-03-01");
  assert.equal(daysBetween("2028-02-28", "2028-03-01"), 2);
  assert.equal(addCivilDays("2027-03-13", 2), "2027-03-15");
  assert.equal(weekday("2027-03-13"), 6);
  assert.equal(weekday("2027-03-14"), 7);
});
test("inherited and fixed-end track ranges resolve independently", () => {
  const model = modelFor(9, 2);
  model.tracks[1].range = {
    mode: "explicit",
    startLocalDate: "2027-01-01",
    endLocalDate: "2027-01-09",
  };
  const plan = projectSchedule({ program: programFor("2027-01-18"), model });
  assert.deepEqual(
    plan.occurrences.filter((x) => x.trackKey === "sat-mobility").map((x) => x.plannedLocalDate),
    ["2027-01-02", "2027-01-09"],
  );
});
test("a dated exception omits an occurrence without shifting other tracks", () => {
  const model = modelFor(9, 2);
  model.tracks[1].exceptions = [{ kind: "omit", date: "2027-01-09" }];
  const plan = projectSchedule({ program: programFor("2027-01-18"), model });
  assert.deepEqual(
    plan.occurrences.filter((x) => x.trackKey === "sat-mobility").map((x) => x.plannedLocalDate),
    ["2027-01-02", "2027-01-16"],
  );
  const baseline = projectSchedule({ program: programFor("2027-01-18"), model: modelFor(9, 2) });
  const surviving = plan.occurrences.find(
    (x) => x.trackKey === "sat-mobility" && x.plannedLocalDate === "2027-01-16",
  );
  const original = baseline.occurrences.find((x) => x.identity === surviving.identity);
  assert.equal(
    surviving.recurrenceOrdinal,
    original.recurrenceOrdinal,
    "omitting a calendar event must not renumber later occurrence identity",
  );
});
test("explicit out-of-range tracks and missing scoped instances emit conflicts", () => {
  const model = modelFor(9, 1);
  model.tracks[1].range = { mode: "explicit", startLocalDate: "2026-12-30" };
  assert.ok(
    projectSchedule({ program: programFor("2027-01-09"), model }).conflicts.some(
      (c) => c.code === "range_outside_program",
    ),
  );
  model.tracks[1].range = { mode: "inherit" };
  model.instances = [];
  assert.ok(
    projectSchedule({ program: programFor("2027-01-09"), model }).conflicts.some(
      (c) => c.code === "missing_scope_instance",
    ),
  );
});

test("projection inherits nested cycle policies while independent Saturday stays fixed", () => {
  const model = modelFor(9, 1);
  model.cycles = [
    { key: "macro", kind: "macro", durationDays: 9, schedulingPolicy: "hybrid" },
    {
      key: "meso",
      kind: "meso",
      parentKey: "macro",
      durationDays: 9,
      schedulingPolicy: "sequential",
    },
    { key: "main", kind: "micro", parentKey: "meso", durationDays: 9 },
  ];
  const plan = projectSchedule({ program: programFor("2027-01-09"), model });
  assert.ok(
    plan.occurrences
      .filter((x) => x.trackKey === "main-climb")
      .every((x) => x.schedulingPolicy === "sequential" && x.policySource === "cycle:meso"),
  );
  assert.ok(
    plan.occurrences
      .filter((x) => x.trackKey === "sat-mobility")
      .every((x) => x.schedulingPolicy === "fixed" && x.policySource === "default"),
  );
  model.tracks[0].schedulingPolicy = "fixed";
  const overridden = projectSchedule({ program: programFor("2027-01-09"), model });
  assert.ok(
    overridden.occurrences
      .filter((x) => x.trackKey === "main-climb")
      .every((x) => x.schedulingPolicy === "fixed" && x.policySource === "track:main-climb"),
  );
});

test("hybrid constraints propose alternatives without changing projected dates", () => {
  const model = modelFor(9, 1);
  model.tracks[0].schedulingPolicy = "hybrid";
  model.tracks[0].constraints = {
    hybridWindow: {
      earliestOffsetDays: -1,
      latestOffsetDays: 1,
    },
  };
  const plan = projectSchedule({ model, program: programFor("2027-01-09") });
  const first = plan.occurrences.find(
    (x) => x.trackKey === "main-climb" && x.relativeDayIndex === 4,
  );
  assert.equal(first.plannedLocalDate, "2027-01-04");
  assert.deepEqual(plan.alternatives[first.identity], ["2027-01-03", "2027-01-04", "2027-01-05"]);
  assert.equal(plan.conflicts.length, 0);
});
test("protected rest conflicts with independent calendar track without deleting it", () => {
  const model = modelFor(9, 1);
  model.relativeDays = [{ cycleKey: "main", dayIndex: 2, kind: "rest", protectedRest: true }];
  const plan = projectSchedule({ model, program: programFor("2027-01-09") });
  assert.ok(
    plan.conflicts.some(
      (x) =>
        x.code === "protected_rest" && x.trackKey === "sat-mobility" && x.date === "2027-01-02",
    ),
  );
  assert.ok(
    plan.occurrences.some(
      (x) => x.trackKey === "sat-mobility" && x.plannedLocalDate === "2027-01-02",
    ),
  );
});
test("hybrid without configured window blocks projection instead of guessing", () => {
  const model = modelFor(9, 1);
  model.tracks[0].schedulingPolicy = "hybrid";
  const plan = projectSchedule({ model, program: programFor("2027-01-09") });
  assert.ok(plan.conflicts.some((x) => x.code === "hybrid_window_missing"));
});

test("rule attribution yields stable versioned contributions without conflating co-dated work", () => {
  const model = modelFor(9, 2);
  model.tracks[0].prescriptionRules = [
    { key: "limit", version: 2, when: { dayIndex: 1 }, snapshot: { title: "Limit" } },
    { key: "accessory", version: 1, when: { dayIndex: 1 }, snapshot: { title: "Accessory" } },
    { key: "strength", version: 3, when: { dayIndex: 4 }, snapshot: { title: "Strength" } },
  ];
  const plan = projectSchedule({ program: programFor("2027-01-18"), model });
  assert.deepEqual(
    plan.prescriptionContributions
      .filter((c) => c.cycleInstanceKey === "main:1")
      .map((c) => c.identity),
    ["main-climb:limit:1", "main-climb:accessory:1", "main-climb:strength:1"],
  );
  assert.ok(plan.prescriptionContributions.some((c) => c.identity === "main-climb:limit:2"));
  assert.equal(
    plan.prescriptionContributions.find((c) => c.identity === "main-climb:limit:1")
      .prescriptionVersion,
    2,
  );
  assert.ok(plan.occurrences.every((o) => o.status === "proposed"));
});
test("explicit per-prescription dependencies report violations, not implicit shifts", () => {
  const model = modelFor(9, 1);
  model.tracks[0].prescriptionRules = [
    { key: "limit", version: 1, when: { dayIndex: 1 }, snapshot: { title: "Limit" } },
    {
      key: "strength",
      version: 1,
      when: { dayIndex: 4 },
      snapshot: { title: "Strength" },
      dependencies: [{ beforeContributionIdentity: "main-climb:limit:1", minSeparationDays: 5 }],
    },
  ];
  const plan = projectSchedule({ program: programFor("2027-01-09"), model });
  assert.ok(
    plan.conflicts.some(
      (c) =>
        c.code === "ordering_or_spacing_violation" && c.occurrenceId === "main-climb:strength:1",
    ),
  );
  assert.equal(
    plan.occurrences.find((o) => o.relativeDayIndex === 4).plannedLocalDate,
    "2027-01-04",
  );
  delete model.tracks[0].prescriptionRules[1].dependencies;
  assert.ok(
    !projectSchedule({ program: programFor("2027-01-09"), model }).conflicts.some(
      (c) => c.code === "ordering_or_spacing_violation",
    ),
  );
});
test("calendar rules use week ordinals unaffected by omitted Saturdays", () => {
  const model = modelFor(9, 3);
  model.tracks[1].prescriptionRules = [
    { key: "gym", version: 1, when: { weekday: 6 }, snapshot: { title: "Gym" } },
  ];
  const first = projectSchedule({ program: programFor("2027-01-27"), model });
  model.tracks[1].exceptions = [{ kind: "omit", date: "2027-01-09" }];
  const second = projectSchedule({ program: programFor("2027-01-27"), model });
  assert.deepEqual(
    second.prescriptionContributions
      .filter((c) => c.trackKey === "sat-mobility")
      .map((c) => c.identity),
    ["sat-mobility:gym:1", "sat-mobility:gym:3", "sat-mobility:gym:4"],
  );
  assert.equal(
    first.prescriptionContributions.find((c) => c.identity === "sat-mobility:gym:3")
      .originalLocalDate,
    "2027-01-16",
  );
});

test("reconciles co-located relative-day prescriptions without guessing track ownership", () => {
  const model = modelFor(9, 1);
  model.relativeDays = [
    {
      cycleKey: "main",
      dayIndex: 4,
      kind: "training",
      prescriptions: [
        {
          key: "strength",
          type: "workout",
          binding: { trackKey: "main-climb", ruleKey: "strength" },
        },
        {
          key: "mobility",
          type: "workout",
          binding: { trackKey: "main-climb", ruleKey: "mobility" },
        },
      ],
    },
  ];
  model.tracks[0].prescriptionRules = [
    { key: "strength", version: 2, when: { dayIndex: 4 }, snapshot: { title: "Strength" } },
    { key: "mobility", version: 1, when: { dayIndex: 4 }, snapshot: { title: "Mobility" } },
  ];
  const plan = projectSchedule({ program: programFor("2027-01-09"), model });
  assert.deepEqual(
    plan.relativeDayBindings.map((x) => x.contributionIdentity),
    ["main-climb:mobility:1", "main-climb:strength:1"],
  );
  assert.ok(!plan.conflicts.some((x) => x.code.includes("bound_contribution")));
});
