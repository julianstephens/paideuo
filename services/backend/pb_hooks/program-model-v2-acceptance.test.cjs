/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { projectSchedule, addCivilDays } = require("./program-model-v2-projection.cjs");
const { assessSequentialMove } = require("./program-model-v2-policy.cjs");
const { assessBoundaryChange } = require("./program-model-v2-boundaries.cjs");
const { validateModelGraph, serialize } = require("./program-model-v2-domain.cjs");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");

const contract = JSON.parse(
  readFileSync(resolve(__dirname, "../../../docs/examples/program-model-v2-fixtures.json"), "utf8"),
);
const fixture = (name) => {
  const found = contract.cases.find((c) => c.id === name);
  assert.ok(found, "Missing approved contract fixture " + name);
  return found;
};
const program = (days, start = "2027-01-01") => ({
  key: "acceptance",
  timezone: "America/New_York",
  startLocalDate: start,
  endLocalDate: addCivilDays(start, days - 1),
  schedulingPolicy: "fixed",
});
const model = (days, count = 3) => ({
  modelVersion: 2,
  programKey: "acceptance",
  timezone: "America/New_York",
  cycles: [{ key: "micro", kind: "micro", durationDays: days }],
  instances: Array.from({ length: count }, (_, i) => ({
    key: "micro:" + (i + 1),
    cycleKey: "micro",
    ordinal: i + 1,
    startRelativeDay: i * days + 1,
    endRelativeDayExclusive: (i + 1) * days + 1,
  })),
  relativeDays: [
    {
      cycleKey: "micro",
      dayIndex: 1,
      kind: "training",
      prescriptions: [
        { key: "primary", type: "workout", binding: { trackKey: "climb", ruleKey: "primary" } },
      ],
    },
    {
      cycleKey: "micro",
      dayIndex: 4,
      kind: "training",
      prescriptions: [
        { key: "strength", type: "workout", binding: { trackKey: "climb", ruleKey: "strength" } },
      ],
    },
  ],
  tracks: [
    {
      key: "climb",
      scopeCycleKey: "micro",
      temporalBasis: "cycle_relative",
      recurrence: { kind: "each_cycle_instance", dayIndices: [1, 4] },
      prescriptionRules: [
        { key: "primary", version: 1, when: { dayIndex: 1 }, snapshot: { title: "Limit" } },
        { key: "strength", version: 1, when: { dayIndex: 4 }, snapshot: { title: "Strength" } },
      ],
    },
    {
      key: "saturday",
      temporalBasis: "calendar_relative",
      schedulingPolicy: "fixed",
      recurrence: { kind: "weekly", weekdays: [6] },
      prescriptionRules: [
        {
          key: "mobility",
          version: 1,
          when: { weekday: 6 },
          snapshot: { title: "Saturday mobility" },
        },
      ],
    },
  ],
});
const plan = (m, start = "2027-01-01", count = 3) => {
  const micro = m.cycles.find((c) => c.key === "micro");
  return projectSchedule({ program: program(micro.durationDays * count, start), model: m });
};

test("canonical contract covers all requested cycle lengths", () => {
  for (const id of [
    "micro-5",
    "rolling-9-plus-saturday",
    "micro-10",
    "micro-14",
    "gpp-two-week-cutover",
    "late-sequential",
    "hybrid-protected-rest",
    "dst-and-leap",
    "dependency-scoped-revision",
    "published-cycle-edit",
  ]) {
    fixture(id);
  }
  for (const duration of [5, 7, 9, 10, 14]) {
    const m = model(duration);
    const p = plan(m);
    assert.deepEqual(p.conflicts, [], "unexpected conflict for " + duration + " days");
    assert.equal(p.prescriptionContributions.filter((c) => c.trackKey === "climb").length, 6);
    assert.equal(p.relativeDayBindings.length, 6);
    assert.deepEqual(
      p.occurrences
        .filter((o) => o.trackKey === "climb" && o.relativeDayIndex === 1)
        .map((o) => o.plannedLocalDate),
      [0, 1, 2].map((n) => addCivilDays("2027-01-01", n * duration)),
    );
    assert.ok(
      p.occurrences
        .filter((o) => o.trackKey === "saturday")
        .every((o) => new Date(o.plannedLocalDate + "T00:00:00Z").getUTCDay() === 6),
    );
    assert.equal(
      p.prescriptionContributions.length,
      p.relativeDayBindings.length + p.occurrences.filter((o) => o.trackKey === "saturday").length,
    );
  }
});

test("nine-day rolling primary rhythm and fixed Saturday remain independent and uncomposed", () => {
  const canonical = fixture("rolling-9-plus-saturday");
  assert.equal(canonical.cycle.durationDays, 9);
  const m = model(9);
  m.relativeDays.push({
    cycleKey: "micro",
    dayIndex: 2,
    kind: "training",
    prescriptions: [
      { key: "second", type: "workout", binding: { trackKey: "climb", ruleKey: "second" } },
    ],
  });
  m.tracks[0].recurrence.dayIndices.push(2);
  m.tracks[0].prescriptionRules.push({
    key: "second",
    version: 1,
    when: { dayIndex: 2 },
    snapshot: { title: "Supplemental climbing" },
  });
  const p = plan(m);
  assert.deepEqual(
    p.occurrences.filter((o) => o.trackKey === "saturday").map((o) => o.plannedLocalDate),
    ["2027-01-02", "2027-01-09", "2027-01-16", "2027-01-23"],
  );
  const sameDay = p.prescriptionContributions.filter((c) => c.plannedLocalDate === "2027-01-02");
  assert.deepEqual(sameDay.map((c) => c.trackKey).sort(), ["climb", "saturday"]);
  assert.notEqual(sameDay[0].identity, sameDay[1].identity);
  assert.ok(p.occurrences.every((o) => o.status === "proposed"));
  assert.deepEqual(p.conflicts, []);
});

test("nested 27-day macro/meso/micro policy precedence and safe boundary previews", () => {
  const m = model(9);
  m.cycles = [
    { key: "macro", kind: "macro", durationDays: 27, schedulingPolicy: "hybrid" },
    {
      key: "meso",
      kind: "meso",
      parentKey: "macro",
      durationDays: 27,
      schedulingPolicy: "sequential",
    },
    {
      key: "micro",
      kind: "micro",
      parentKey: "meso",
      durationDays: 9,
      boundaryPolicy: "bounded_elastic",
      boundaryOptions: {
        minDurationDays: 8,
        maxDurationDays: 10,
      },
    },
  ];
  m.instances = [
    {
      key: "macro:1",
      cycleKey: "macro",
      ordinal: 1,
      startRelativeDay: 1,
      endRelativeDayExclusive: 28,
    },
    {
      key: "meso:1",
      cycleKey: "meso",
      parentKey: "macro:1",
      ordinal: 1,
      startRelativeDay: 1,
      endRelativeDayExclusive: 28,
    },
    ...m.instances.map((i) => ({ ...i, parentKey: "meso:1" })),
  ];
  assert.equal(validateModelGraph(m), true);
  const p = plan(m);
  assert.ok(
    p.occurrences
      .filter((o) => o.trackKey === "climb")
      .every((o) => o.schedulingPolicy === "sequential" && o.policySource === "cycle:meso"),
  );
  assert.ok(
    p.occurrences
      .filter((o) => o.trackKey === "saturday")
      .every((o) => o.schedulingPolicy === "fixed" && o.policySource === "track:saturday"),
  );
  const noOp = assessBoundaryChange({ model: m, instanceKey: "micro:1", proposedDurationDays: 9 });
  assert.equal(noOp.changed, false);
  const overlap = assessBoundaryChange({
    model: m,
    instanceKey: "micro:1",
    proposedDurationDays: 10,
  });
  assert.ok(overlap.conflicts.some((c) => c.code === "sibling_boundary_overlap"));
  const outside = assessBoundaryChange({
    model: m,
    instanceKey: "micro:1",
    proposedDurationDays: 11,
  });
  assert.ok(outside.conflicts.some((c) => c.code === "outside_elastic_bounds"));
  assert.equal(m.instances[2].endRelativeDayExclusive, 10);
});

test("sequential order never invents dependent moves without declared edges", () => {
  fixture("dependency-scoped-revision");
  const m = model(9);
  m.cycles[0].schedulingPolicy = "sequential";
  const p = plan(m);
  const first = p.occurrences.find(
    (o) => o.trackKey === "climb" && o.relativeDayIndex === 4 && o.cycleInstanceKey === "micro:1",
  );
  const next = p.occurrences.find(
    (o) => o.trackKey === "climb" && o.relativeDayIndex === 1 && o.cycleInstanceKey === "micro:2",
  );
  assert.equal(first.plannedLocalDate, "2027-01-04");
  const unchanged = assessSequentialMove({
    occurrences: p.occurrences,
    move: { identity: first.identity, toLocalDate: "2027-01-06" },
  });
  assert.deepEqual(unchanged.proposals, []);
  const constrained = assessSequentialMove({
    occurrences: p.occurrences,
    move: { identity: first.identity, toLocalDate: "2027-01-06" },
    dependencies: [{ before: first.identity, after: next.identity, minSeparationDays: 5 }],
  });
  assert.deepEqual(
    constrained.proposals.map((x) => x.identity),
    [next.identity],
  );
  assert.equal(constrained.proposals[0].toLocalDate, "2027-01-11");
  assert.ok(constrained.proposals.every((x) => x.trackKey !== "saturday"));
  assert.equal(
    p.occurrences.find((o) => o.identity === next.identity).plannedLocalDate,
    "2027-01-10",
  );
});

test("protected rest blocks hybrid candidates, while dates stay unchanged", () => {
  fixture("hybrid-protected-rest");
  const m = model(9, 1);
  m.relativeDays.push({ cycleKey: "micro", dayIndex: 3, kind: "rest", protectedRest: true });
  m.tracks[0].schedulingPolicy = "hybrid";
  m.tracks[0].constraints = { hybridWindow: { earliestOffsetDays: -1, latestOffsetDays: 2 } };
  const p = plan(m, "2027-01-01", 1);
  const day4 = p.occurrences.find((o) => o.trackKey === "climb" && o.relativeDayIndex === 4);
  assert.equal(day4.plannedLocalDate, "2027-01-04");
  assert.ok(!p.alternatives[day4.identity].includes("2027-01-03"));
  assert.ok(p.alternatives[day4.identity].includes("2027-01-04"));
  assert.ok(p.occurrences.every((o) => o.originalLocalDate === o.plannedLocalDate));
});

test("explicit ordinal undulation binds to one versioned contribution per cycle instance", () => {
  const m = model(9);
  const day = m.relativeDays[0].prescriptions[0];
  day.binding.variants = [{ ruleKey: "high", ordinals: [2] }];
  const primary = m.tracks[0].prescriptionRules[0];
  primary.when.ordinals = [1, 3];
  primary.version = 2;
  m.tracks[0].prescriptionRules.push({
    key: "high",
    version: 3,
    when: { dayIndex: 1, ordinals: [2] },
    snapshot: { title: "High-intensity limit" },
  });
  const p = plan(m);
  assert.deepEqual(p.conflicts, []);
  assert.deepEqual(
    p.relativeDayBindings
      .filter((x) => x.relativePrescriptionKey === "primary")
      .map((x) => [x.instanceKey, x.sourceRuleKey, x.prescriptionVersion]),
    [
      ["micro:1", "primary", 2],
      ["micro:2", "high", 3],
      ["micro:3", "primary", 2],
    ],
  );
  assert.equal(p.relativeDayBindings.length, 6);
  assert.deepEqual(
    p.prescriptionContributions
      .filter((c) => c.relativeDayIndex === 1)
      .map((c) => c.prescriptionSnapshot.title),
    ["Limit", "High-intensity limit", "Limit"],
  );
  assert.deepEqual(p, plan(m), "projection must be deterministic");
});

test("undulation rejects ambiguous recurrence ordinals rather than guessing", () => {
  const m = model(9);
  const day = m.relativeDays[0].prescriptions[0];
  day.binding.variants = [
    { ruleKey: "high", ordinals: [2] },
    { ruleKey: "high-2", ordinals: [2] },
  ];
  m.tracks[0].prescriptionRules.push(
    { key: "high", version: 2, when: { dayIndex: 1, ordinals: [2] }, snapshot: { title: "High" } },
    {
      key: "high-2",
      version: 2,
      when: { dayIndex: 1, ordinals: [2] },
      snapshot: { title: "Alternate" },
    },
  );
  assert.throws(() => validateModelGraph(m), /Overlapping relative-day variant ordinals/);
});

test("partial horizon, DST and leap boundary keep source identity stable", () => {
  fixture("dst-and-leap");
  const m = model(9, 3);
  const start = "2028-02-27";
  const full = plan(m, start);
  const first = projectSchedule({
    program: program(27, start),
    model: m,
    throughLocalDate: "2028-03-09",
  });
  assert.ok(full.occurrences.some((o) => o.plannedLocalDate === "2028-02-27"));
  assert.equal(addCivilDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addCivilDays("2028-03-11", 2), "2028-03-13");
  for (const c of first.prescriptionContributions) {
    assert.ok(full.prescriptionContributions.some((x) => x.identity === c.identity));
  }
  assert.equal(first.relativeDayBindings.length, 3);
});

test("synthetic two-week GPP weekday parity; not a production migration validation", () => {
  const canonical = fixture("gpp-two-week-cutover");
  assert.equal(canonical.migration.kind, "one_time_v2_only");
  const m = model(7, 2);
  m.tracks = [
    {
      key: "gpp",
      temporalBasis: "calendar_relative",
      schedulingPolicy: "fixed",
      recurrence: { kind: "weekly", weekdays: [1, 2, 4, 5, 6] },
      prescriptionRules: [
        {
          key: "day",
          version: 1,
          when: { weekday: 1 },
          snapshot: { title: "Foundation strength" },
        },
      ],
    },
  ];
  m.relativeDays = [];
  const p = projectSchedule({ model: m, program: program(14, "2026-11-30") });
  const dates = p.occurrences.map((o) => o.plannedLocalDate);
  assert.deepEqual(dates, [
    "2026-11-30",
    "2026-12-01",
    "2026-12-03",
    "2026-12-04",
    "2026-12-05",
    "2026-12-07",
    "2026-12-08",
    "2026-12-10",
    "2026-12-11",
    "2026-12-12",
  ]);
  assert.equal(p.prescriptionContributions.length, 2);
  assert.ok(
    p.occurrences.every(
      (o) => o.status === "proposed" && o.originalLocalDate === o.plannedLocalDate,
    ),
  );
  assert.equal(
    serialize(p),
    serialize(
      projectSchedule({
        model: m,
        program: program(14, "2026-11-30"),
      }),
    ),
  );
});
