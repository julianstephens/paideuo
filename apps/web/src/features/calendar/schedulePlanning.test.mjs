import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cycleContextsOn,
  daySessionGroups,
  orderDaySessions,
  protectedRestDates,
  scheduleAdjustment,
  scheduleInsertionOptions,
  scheduleView,
} from "./schedulePlanning.ts";

const date = "2027-01-05";
const seal = "a".repeat(64);
const workout = {
  executionId: "execution-1",
  plannedLocalDate: date,
  timezone: "America/New_York",
  snapshotHash: seal,
  members: [{ contributionIdentity: "contribution-1" }],
};
const session = {
  id: "v2-runtime:execution-1",
  programId: "program-1",
  scheduledDate: date,
  timezone: workout.timezone,
  revision: "v2-runtime:program-1:" + seal,
  status: "planned",
  prescription: { sessionType: "strength", trainingPeriod: "am" },
};
const context = {
  programId: "program-1",
  name: "Project cycle",
  status: "active",
  workspace: {
    anchor: { timezone: workout.timezone },
    cycles: [
      {
        key: "cycle-1",
        days: [
          { date: "2027-01-04", kind: "training", protectedRest: false },
          { date, kind: "training", protectedRest: false },
          { date: "2027-01-06", kind: "rest", protectedRest: true },
          { date: "2027-01-07", kind: "unspecified", protectedRest: false },
        ],
      },
      { key: "cycle-2", days: [{ date: "2027-01-08", kind: "rest", protectedRest: true }] },
    ],
  },
  workouts: [workout],
  runtime: { enabled: true, completedExecutionIds: [], authorityVersion: 3, basisHash: "basis" },
};
const instant = new Date("2027-01-06T02:00:00Z");

test("schedule defaults to week; month and agenda are explicit URL views", () => {
  assert.equal(scheduleView(null), "week");
  assert.equal(scheduleView("unknown"), "week");
  assert.equal(scheduleView("month"), "month");
  assert.equal(scheduleView("agenda"), "agenda");
});

test("explicit periods group training without classifying unknown periods or rest as workouts", () => {
  const pm = {
    ...session,
    id: "pm",
    prescription: { ...session.prescription, trainingPeriod: "pm" },
  };
  const flexible = { ...session, id: "flex", prescription: { sessionType: "climbing" } };
  const rest = { ...session, id: "rest", status: "rest" };
  const groups = daySessionGroups([pm, flexible, rest, session]);
  assert.deepEqual(
    groups.groups.map((g) => [g.period, g.sessions.map((s) => s.id)]),
    [
      ["am", [session.id]],
      ["pm", ["pm"]],
      ["flexible", ["flex"]],
    ],
  );
  assert.deepEqual(groups.rest, [rest]);
  assert.equal(daySessionGroups([pm]).groups.length, 1);
});

test("Saturday sessions display AM before PM regardless of API order, with stable ties", () => {
  const saturday = "2026-12-26";
  const item = (id, trainingPeriod, status = "planned") => ({
    ...session,
    id,
    scheduledDate: saturday,
    status,
    prescription: { ...session.prescription, trainingPeriod },
  });
  const pm1 = item("evening-mobility", "pm");
  const pm2 = item("evening-accessories", "pm");
  const am1 = item("strength-and-stability", "am");
  const am2 = item("morning-technique", "am");
  const flexible = item("morning-in-name-only", undefined);
  const rest = item("rest", "am", "rest");
  const source = [pm1, rest, flexible, am1, pm2, am2];
  assert.deepEqual(orderDaySessions(source), [am1, am2, pm1, pm2, flexible, rest]);
  assert.deepEqual(source, [pm1, rest, flexible, am1, pm2, am2]);
});

test("protected rest is explicit, program-scoped and deduplicated without guessing missing dates", () => {
  assert.deepEqual(
    [...protectedRestDates([context, { ...context, programId: "other" }])],
    ["2027-01-06", "2027-01-08"],
  );
  const [relative] = cycleContextsOn([context], date);
  assert.equal(relative.dayIndex, 2);
  assert.equal(relative.cycleIndex, 1);
  assert.equal(relative.cycle.days.length, 4);
  assert.equal(cycleContextsOn([context], "2027-01-07")[0].day.protectedRest, false);
  assert.equal(cycleContextsOn([context], "2027-01-09").length, 0);
});

test("native adjustment needs exact seal, verified enabled authority, matching civil date and open program", () => {
  assert.equal(scheduleAdjustment(session, [context], instant)?.today, date);
  for (const invalid of [
    { ...session, status: "completed" },
    { ...session, status: "skipped" },
    { ...session, status: "rest" },
    { ...session, id: "v2-history:execution-1" },
    { ...session, revision: "stale" },
    { ...session, timezone: "UTC" },
    { ...session, scheduledDate: "2027-01-04" },
  ])
    assert.equal(scheduleAdjustment(invalid, [context], instant), undefined);
  for (const invalid of [
    { ...context, status: "completed" },
    { ...context, status: "archived" },
    { ...context, status: undefined },
    { ...context, runtime: undefined },
    { ...context, runtime: { ...context.runtime, enabled: false } },
    { ...context, runtime: { ...context.runtime, completedExecutionIds: [workout.executionId] } },
    { ...context, runtime: { ...context.runtime, basisHash: undefined } },
  ])
    assert.equal(scheduleAdjustment(session, [invalid], instant), undefined);
  assert.equal(scheduleAdjustment(session, [context], new Date("2027-01-06T12:00:00Z")), undefined);
  assert.equal(scheduleAdjustment(session, [], instant), undefined);
});

test("program insertion requires a verified open program, future source, and unprotected civil day", () => {
  assert.equal(scheduleInsertionOptions([context], date, instant).length, 1);
  assert.equal(scheduleInsertionOptions([context], "2027-01-07", instant).length, 1);
  for (const blocked of ["2027-01-04", "2027-01-06", "2027-01-09"])
    assert.deepEqual(scheduleInsertionOptions([context], blocked, instant), []);
  for (const blocked of [
    { ...context, status: "completed" },
    { ...context, runtime: undefined },
    { ...context, runtime: { ...context.runtime, completedExecutionIds: [workout.executionId] } },
  ])
    assert.deepEqual(scheduleInsertionOptions([blocked], date, instant), []);
});
