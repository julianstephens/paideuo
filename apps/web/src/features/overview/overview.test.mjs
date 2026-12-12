import assert from "node:assert/strict";
import test from "node:test";
import { nextRestDay, planningDecisions, selectCurrentBlock, summarizeWeek } from "./overview.ts";

const workout = (id, date, status, extra = {}) => ({
  id, scheduledDate: date, status, manuallyMoved: false,
  prescription: { title: id, sessionType: "strength", optional: false,
    plannedDurationMin: 60, ...extra },
});
const rest = (id, date) => workout(id, date, "rest", {
  sessionType: "rest", plannedDurationMin: null,
});
const program = (id, status = "active", scheduled = true) => ({
  id, name: id, objective: "Build capacity", status, scheduled,
});
const block = {
  id: "block-1", name: "Foundation", objective: "Build general endurance",
  start: "2026-12-07", end: "2027-01-03", durationWeeks: 4,
  weeks: [
    { id: "week-1", position: 1, label: "Adaptation", start: "2026-12-07",
      end: "2026-12-13", recovery: false },
    { id: "week-2", position: 2, label: "", start: "2026-12-14",
      end: "2026-12-20", recovery: false },
  ],
};

test("current block resolves to active scheduled program and correct editable week", () => {
  const annual = [
    { id: "not-active", name: "Draft", blocks: [block] },
    { id: "current", name: "Current", blocks: [block] },
  ];
  const selected = selectCurrentBlock(
    [program("not-active", "draft"), program("current")], annual, "2026-12-10",
  );
  assert.equal(selected.programId, "current");
  assert.equal(selected.blockId, "block-1");
  assert.equal(selected.weekId, "week-1");
  assert.equal(selected.weekPosition, 1);
  assert.equal(selected.totalWeeks, 4);
  assert.equal(selectCurrentBlock([program("current")], annual, "2026-11-01"), null);
  assert.equal(selectCurrentBlock([program("current", "active", false)], annual,
    "2026-12-10"), null);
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
  const summary = summarizeWeek([
    workout("later", "2026-12-11", "planned"), rest("rest", "2026-12-13"),
  ], "2026-12-07", "2026-12-13", "2026-12-10");
  assert.equal(summary.resolvedAdherence, null);
  assert.equal(summary.required, 1);
  assert.equal(summary.restDays, 1);
});

test("decision queue is grounded, owner-scoped by incoming reports and safely linked", () => {
  const overdue = workout("past", "2026-12-08", "planned");
  const optional = workout("optional", "2026-12-08", "planned", { optional: true });
  const moved = { ...workout("moved", "2026-12-12", "planned"), manuallyMoved: true };
  const reviews = [
    { weekId: "old", blockId: "block-1", label: "Week 1",
      updated: null, window: { start: "2026-11-30", end: "2026-12-06" } },
    { weekId: "upcoming", blockId: "block-1", label: "Week 2",
      updated: null, window: { start: "2026-12-07", end: "2026-12-13" } },
    { weekId: "done", blockId: "block-1", label: "Week 0",
      updated: "2026-12-01", window: { start: "2026-11-23", end: "2026-11-29" } },
  ];
  const result = planningDecisions(
    [overdue, optional, moved, rest("rest", "2026-12-08")], reviews,
    "2026-12-10", "program-1", true,
  );
  assert.deepEqual(result.map(x => x.kind), ["overdue", "revisions", "review", "moved"]);
  assert.equal(result[0].to, "/schedule?date=2026-12-08&session=past");
  assert.equal(result[2].to, "/programs/program-1/weekly-reviews/old");
  assert.deepEqual(planningDecisions([], [], "2026-12-10", null, false), []);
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
