import assert from "node:assert/strict";
import test from "node:test";
import {
  cycleCalendarRanges,
  uncoveredCycleRanges,
  nextRestDay,
  selectCurrentBlock,
  selectCurrentNativeCycle,
  summarizeWeek,
  upcomingSessions,
} from "./overview.ts";

const workout = (id, date, status, extra = {}) => ({
  id,
  scheduledDate: date,
  status,
  manuallyMoved: false,
  prescription: {
    title: id,
    sessionType: "strength",
    optional: false,
    plannedDurationMin: 60,
    ...extra,
  },
});
const rest = (id, date) =>
  workout(id, date, "rest", {
    sessionType: "rest",
    plannedDurationMin: null,
  });
const program = (id, status = "active", scheduled = true) => ({
  id,
  name: id,
  objective: "Build capacity",
  status,
  scheduled,
});
const block = {
  id: "block-1",
  name: "Foundation",
  objective: "Build general endurance",
  start: "2026-12-07",
  end: "2027-01-03",
  durationWeeks: 4,
  weeks: [
    {
      id: "week-1",
      position: 1,
      label: "Adaptation",
      start: "2026-12-07",
      end: "2026-12-13",
      recovery: false,
    },
    {
      id: "week-2",
      position: 2,
      label: "",
      start: "2026-12-14",
      end: "2026-12-20",
      recovery: false,
    },
  ],
};

test("current block resolves to active scheduled program and correct editable week", () => {
  const annual = [
    { id: "not-active", name: "Draft", blocks: [block] },
    { id: "current", name: "Current", blocks: [block] },
  ];
  const selected = selectCurrentBlock(
    [program("not-active", "draft"), program("current")],
    annual,
    "2026-12-10",
  );
  assert.equal(selected.programId, "current");
  assert.equal(selected.blockId, "block-1");
  assert.equal(selected.weekId, "week-1");
  assert.equal(selected.weekPosition, 1);
  assert.equal(selected.totalWeeks, 4);
  assert.equal(selectCurrentBlock([program("current")], annual, "2026-11-01"), null);
  assert.equal(
    selectCurrentBlock([program("current", "active", false)], annual, "2026-12-10"),
    null,
  );
});

test("weekly progress excludes rest days and optional workouts from required adherence", () => {
  const sessions = [
    workout("done", "2026-12-07", "completed"),
    workout("missed", "2026-12-08", "planned", { plannedDurationMin: null }),
    workout("later", "2026-12-11", "planned", { plannedDurationMin: 90 }),
    workout("optional", "2026-12-09", "completed", { optional: true }),
    rest("recovery", "2026-12-10"),
    workout("next-week", "2026-12-14", "completed"),
  ];
  const summary = summarizeWeek(sessions, "2026-12-07", "2026-12-13", "2026-12-10");
  assert.equal(summary.required, 3);
  assert.equal(summary.completed, 1);
  assert.equal(summary.overdue, 1);
  assert.equal(summary.upcoming, 1);
  assert.equal(summary.restDays, 1);
  assert.equal(summary.optionalCompleted, 1);
  assert.equal(summary.resolvedAdherence, 0.5);
  assert.equal(summary.plannedMinutes, 210);
  assert.equal(summary.specifiedDurations, 3);
  assert.equal(summary.plannedWorkouts, 4);
});

test("only future required sessions leave adherence unavailable, not zero", () => {
  const summary = summarizeWeek(
    [workout("later", "2026-12-11", "planned"), rest("rest", "2026-12-13")],
    "2026-12-07",
    "2026-12-13",
    "2026-12-10",
  );
  assert.equal(summary.resolvedAdherence, null);
  assert.equal(summary.required, 1);
  assert.equal(summary.restDays, 1);
});

test("next rest day uses the next explicit recovery session, not the rest count", () => {
  const sessions = [
    rest("past", "2026-12-06"),
    workout("strength", "2026-12-11", "planned"),
    rest("sunday", "2026-12-13"),
    rest("following", "2026-12-20"),
  ];
  assert.equal(nextRestDay(sessions, "2026-12-10"), "2026-12-13");
  assert.equal(nextRestDay(sessions, "2026-12-14"), "2026-12-20");
  assert.equal(nextRestDay(sessions, "2026-12-21"), null);
});

test("native active program uses full arbitrary-length microcycle and ignores closed or unpublished runtime", () => {
  const native = { ...program("native", "draft", false), nativeRuntime: true };
  const cycles = [
    { id: "one", start: "2027-01-01", end: "2027-01-09", ordinal: 1, dayCount: 9 },
    { id: "two", start: "2027-01-10", end: "2027-01-18", ordinal: 2, dayCount: 9 },
  ];
  const annual = [{ id: "native", name: "Native", start: "2027-01-01", end: "2027-01-18", cycles }];
  const selected = selectCurrentNativeCycle([native], annual, "2027-01-18");
  assert.equal(selected.cycle.id, "two");
  assert.equal(selected.day, 9);
  assert.equal(selected.position, 2);
  assert.equal(selected.total, 2);
  assert.equal(selected.completeHorizon, true);
  assert.equal(
    selectCurrentNativeCycle([{ ...native, status: "archived" }], annual, "2027-01-18"),
    null,
  );
  assert.equal(
    selectCurrentNativeCycle([{ ...native, nativeRuntime: false }], annual, "2027-01-18"),
    null,
  );
  assert.equal(
    selectCurrentNativeCycle([native], [{ ...annual[0], cycles: [cycles[1]] }], "2027-01-18")
      .completeHorizon,
    false,
  );
});
test("long cycles read inclusive calendar pages without gaps or duplicated dates", () => {
  assert.deepEqual(cycleCalendarRanges("2027-01-01", "2027-03-01"), [
    { start: "2027-01-01", end: "2027-02-11" },
    { start: "2027-02-12", end: "2027-03-01" },
  ]);
});

test("overview upcoming sessions follow civil dates and explicit AM/PM order", () => {
  const sessions = [
    workout("tomorrow", "2026-12-27", "planned"),
    workout("evening", "2026-12-26", "planned", { trainingPeriod: "pm" }),
    workout("past", "2026-12-25", "planned"),
    workout("flexible", "2026-12-26", "planned"),
    workout("morning", "2026-12-26", "planned", { trainingPeriod: "am" }),
    workout("completed", "2026-12-26", "completed"),
    rest("rest", "2026-12-26"),
  ];
  assert.deepEqual(
    upcomingSessions(sessions, "2026-12-26").map((s) => s.id),
    ["morning", "evening", "flexible", "rest", "tomorrow"],
  );
  assert.deepEqual(
    upcomingSessions(sessions, "2026-12-26", 2).map((s) => s.id),
    ["morning", "evening"],
  );
});

test("overview reads only microcycle dates outside the already loaded compact range", () => {
  assert.deepEqual(
    uncoveredCycleRanges("2026-12-14", "2026-12-22", "2026-12-14", "2026-12-27"),
    [],
  );
  assert.deepEqual(uncoveredCycleRanges("2026-12-09", "2026-12-30", "2026-12-14", "2026-12-27"), [
    { start: "2026-12-09", end: "2026-12-13" },
    { start: "2026-12-28", end: "2026-12-30" },
  ]);
  assert.deepEqual(uncoveredCycleRanges("2026-12-01", "2026-12-09", "2026-12-14", "2026-12-27"), [
    { start: "2026-12-01", end: "2026-12-09" },
  ]);
});
test("compact overview cards retain required adherence and explicit rest without evidence payloads", () => {
  const full = [
    workout("done", "2026-12-14", "completed"),
    workout("optional", "2026-12-14", "completed", { optional: true }),
    workout("later", "2026-12-15", "planned", { trainingPeriod: "am" }),
    rest("rest", "2026-12-16"),
  ];
  const cards = full.map(({ prescription, ...session }) => ({ ...session, ...prescription }));
  assert.deepEqual(
    summarizeWeek(cards, "2026-12-14", "2026-12-16", "2026-12-14"),
    summarizeWeek(full, "2026-12-14", "2026-12-16", "2026-12-14"),
  );
  assert.equal(
    summarizeWeek(cards.slice(0, 3), "2026-12-14", "2026-12-16", "2026-12-14", ["2026-12-16"])
      .restDays,
    1,
  );
  assert.equal(nextRestDay(cards.slice(0, 3), "2026-12-14", ["2026-12-16"]), "2026-12-16");
  assert.deepEqual(
    upcomingSessions(cards, "2026-12-14").map((card) => card.id),
    ["later", "rest"],
  );
});
