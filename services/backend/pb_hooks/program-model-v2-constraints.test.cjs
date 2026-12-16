/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validatePlacementConstraints,
  evaluateScheduleConstraints,
} = require("./program-model-v2-constraints.cjs");
const occurrence = (identity, date, trackKey = "climb", schedulingPolicy = "hybrid") => ({
  identity,
  originalLocalDate: date,
  plannedLocalDate: date,
  trackKey,
  schedulingPolicy,
});
const evaluate = (occurrences, byTrack = {}, protectedDates = [], range) =>
  evaluateScheduleConstraints({ occurrences, byTrack, protectedDates, range });

test("hybrid window returns alternatives but never moves the scheduled date", () => {
  const before = occurrence("a", "2027-01-06");
  const result = evaluate(
    [before],
    {
      climb: {
        hybridWindow: { earliestOffsetDays: -2, latestOffsetDays: 2 },
        allowedWeekdays: [1, 2, 3, 4, 5],
      },
    },
    [],
    { start: "2027-01-01", end: "2027-01-09" },
  );
  assert.deepEqual(result.alternatives.a, [
    "2027-01-04",
    "2027-01-05",
    "2027-01-06",
    "2027-01-07",
    "2027-01-08",
  ]);
  assert.equal(before.plannedLocalDate, "2027-01-06");
  assert.deepEqual(result.conflicts, []);
});
test("hybrid window cannot silently override protected rest", () => {
  const o = occurrence("a", "2027-01-06");
  const result = evaluate(
    [o],
    {
      climb: {
        hybridWindow: { earliestOffsetDays: -1, latestOffsetDays: 1 },
      },
    },
    ["2027-01-06"],
  );
  assert.deepEqual(result.alternatives.a, ["2027-01-05", "2027-01-07"]);
  assert.ok(result.conflicts.some((x) => x.code === "protected_rest" && x.severity === "hard"));
});
test("hybrid without an explicit window fails closed", () => {
  const result = evaluate([occurrence("a", "2027-01-06")]);
  assert.deepEqual(result.alternatives, {});
  assert.equal(result.conflicts[0].code, "hybrid_window_missing");
});
test("minimum days ordering is an explicit edge, not chronological adjacency", () => {
  const sessions = [
    occurrence("day4", "2027-01-06", "climb", "sequential"),
    occurrence("day7", "2027-01-07", "strength", "sequential"),
  ];
  const result = evaluate(sessions, {
    strength: {
      orderedAfterOccurrenceId: "day4",
      minSeparationDays: 3,
    },
  });
  assert.equal(result.conflicts[0].code, "ordering_or_spacing_violation");
  assert.deepEqual(evaluate(sessions).conflicts, []);
});
test("recovery hours remain unverified when only civil dates are known", () => {
  const sessions = [
    occurrence("before", "2027-03-13", "climb", "fixed"),
    occurrence("after", "2027-03-14", "strength", "fixed"),
  ];
  const rules = { strength: { orderedAfterOccurrenceId: "before", minRecoveryHours: 24 } };
  const result = evaluate(sessions, rules);
  assert.equal(result.unknown[0].code, "recovery_hours_unverified");
  assert.deepEqual(result.conflicts, []);
  sessions[0].endInstant = "2027-03-13T23:00:00-05:00";
  sessions[1].startInstant = "2027-03-14T20:00:00-04:00";
  assert.equal(evaluate(sessions, rules).conflicts[0].code, "insufficient_recovery_hours");
});
test("soft constraints warn while hard protected rest always blocks", () => {
  const result = evaluate(
    [occurrence("a", "2027-01-06")],
    {
      climb: {
        hardness: "soft",
        allowedWeekdays: [6],
        hybridWindow: {
          earliestOffsetDays: 0,
          latestOffsetDays: 0,
        },
      },
    },
    ["2027-01-06"],
  );
  assert.ok(result.warnings.some((x) => x.code === "weekday_not_allowed"));
  assert.ok(result.conflicts.some((x) => x.code === "protected_rest"));
  assert.deepEqual(result.alternatives.a, []);
});
test("invalid window, contradictory bounds, and unknown fields are rejected", () => {
  assert.throws(
    () =>
      validatePlacementConstraints({
        hybridWindow: {
          earliestOffsetDays: 2,
          latestOffsetDays: -2,
        },
      }),
    /Hybrid window/,
  );
  assert.throws(
    () =>
      validatePlacementConstraints({
        earliestLocalDate: "2027-01-09",
        latestLocalDate: "2027-01-04",
      }),
    /earliest date exceeds/,
  );
  assert.throws(() => validatePlacementConstraints({ allowedWeekdays: [1, 1] }), /Invalid allowed/);
  assert.throws(() => validatePlacementConstraints({ scripting: "unsafe" }), /Unknown placement/);
});
test("hybrid dates across leap day and year boundary remain civil", () => {
  const a = occurrence("leap", "2028-02-29");
  const b = occurrence("year", "2027-01-01", "year");
  const result = evaluate([a, b], {
    climb: { hybridWindow: { earliestOffsetDays: -1, latestOffsetDays: 1 } },
    year: { hybridWindow: { earliestOffsetDays: -1, latestOffsetDays: 1 } },
  });
  assert.deepEqual(result.alternatives.leap, ["2028-02-28", "2028-02-29", "2028-03-01"]);
  assert.deepEqual(result.alternatives.year, ["2026-12-31", "2027-01-01", "2027-01-02"]);
});

test("hard protected rest stays hard even if track preference is soft", () => {
  const result = evaluate(
    [occurrence("rest", "2027-01-06")],
    {
      climb: { hardness: "soft" },
    },
    ["2027-01-06"],
  );
  const rest = result.conflicts.find((x) => x.code === "protected_rest");
  assert.ok(rest, "protected rest must be reported");
  assert.equal(rest.severity, "hard");
});
test("hybrid alternatives never cross their cycle or explicit track range", () => {
  const o = occurrence("end", "2027-01-09");
  o.cycleRange = { start: "2027-01-01", end: "2027-01-09" };
  o.activeRange = { start: "2027-01-02", end: "2027-01-09" };
  const result = evaluate([o], {
    climb: {
      hybridWindow: { earliestOffsetDays: -1, latestOffsetDays: 2 },
    },
  });
  assert.deepEqual(result.alternatives.end, ["2027-01-08", "2027-01-09"]);
});

test("structural windows are hard even when a preference is soft", () => {
  const item = occurrence("a", "2027-01-06");
  item.cycleRange = { start: "2027-01-01", end: "2027-01-05" };
  const report = evaluate([item], {
    climb: {
      hardness: "soft",
      hybridWindow: { earliestOffsetDays: -1, latestOffsetDays: 1 },
    },
  });
  assert.ok(
    report.conflicts.some((x) => x.code === "outside_cycle_instance" && x.severity === "hard"),
  );
});

test("explicit contribution dependencies detect cycles and recovery-hour uncertainty", () => {
  const before = occurrence("early", "2027-03-13", "climb", "sequential");
  const after = occurrence("late", "2027-03-14", "climb", "sequential");
  const constraints = {
    late: {
      dependencies: [
        { beforeContributionIdentity: "early", minSeparationDays: 1, minRecoveryHours: 24 },
      ],
    },
  };
  const uncertain = evaluateScheduleConstraints({
    occurrences: [before, after],
    byOccurrence: constraints,
  });
  assert.ok(uncertain.unknown.some((x) => x.code === "recovery_hours_unverified"));
  before.endInstant = "2027-03-13T23:00:00-05:00";
  after.startInstant = "2027-03-14T20:00:00-04:00";
  const known = evaluateScheduleConstraints({
    occurrences: [before, after],
    byOccurrence: constraints,
  });
  assert.ok(known.conflicts.some((x) => x.code === "insufficient_recovery_hours"));
  const cyclic = evaluateScheduleConstraints({
    occurrences: [before, after],
    byOccurrence: {
      early: { dependencies: [{ beforeContributionIdentity: "late", minSeparationDays: 1 }] },
      late: constraints.late,
    },
  });
  assert.equal(cyclic.conflicts.filter((x) => x.code === "dependency_cycle").length, 2);
});
