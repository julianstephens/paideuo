import assert from "node:assert/strict";
import test from "node:test";
import { planningDecisions } from "./attention.ts";

const now = new Date("2026-12-10T05:00:00Z");
const session = (id, scheduledDate, status = "planned", extra = {}) => ({
  id,
  programId: "program-1",
  timezone: "America/New_York",
  scheduledDate,
  status,
  manuallyMoved: false,
  prescription: { title: id, sessionType: "strength", optional: false },
  ...extra,
});
const derive = (sessions, extra = {}) =>
  planningDecisions({
    sessions,
    now,
    programId: "program-1",
    pendingRevisions: false,
    ...extra,
  });

test("overdue clears on explicit skip, completion or reschedule", () => {
  const past = session("past", "2026-12-09");
  const [overdue] = derive([past]);
  assert.deepEqual(derive([{ ...past, status: "skipped" }]), []);
  assert.equal(overdue.kind, "missed-required-work");
  assert.equal(overdue.evidence[1].value, "Overdue");
  assert.equal(overdue.to, "/schedule?view=week&date=2026-12-09&session=past");
  assert.deepEqual(derive([{ ...past, status: "completed" }]), []);
  assert.deepEqual(derive([{ ...past, scheduledDate: "2026-12-11" }]), []);
  assert.equal(derive([past])[0].key, overdue.key);
});

test("session timezone controls overdue boundary, including DST", () => {
  const ny = session("ny", "2026-12-09");
  const la = session("la", "2026-12-09", "planned", { timezone: "America/Los_Angeles" });
  assert.deepEqual(
    derive([ny, la]).map((d) => d.sourceIds[0]),
    ["ny"],
  );
  assert.deepEqual(derive([ny], { now: new Date("2026-12-10T04:59:59Z") }), []);
  const summer = session("summer", "2026-07-01");
  assert.equal(derive([summer], { now: new Date("2026-07-02T04:00:00Z") }).length, 1);
  assert.deepEqual(derive([{ ...ny, timezone: "invalid" }]), []);
});

test("optional, rest, moved future, foreign program and completed sessions are excluded", () => {
  const past = "2026-12-09";
  const optional = session("optional", past, "planned");
  const rest = session("rest", past);
  assert.deepEqual(
    derive([
      { ...optional, prescription: { ...optional.prescription, optional: true } },
      { ...rest, prescription: { ...rest.prescription, rest: true } },
      { ...rest, prescription: { ...rest.prescription, sessionType: "rest" } },
      { ...rest, status: "rest" },
      session("foreign", past, "planned", { programId: "other" }),
      session("one-off", past, "skipped", { programId: null }),
      session("done", past, "completed"),
      session("moved", "2026-12-11", "planned", { manuallyMoved: true }),
      session("today", "2026-12-10"),
    ]),
    [],
  );
  assert.equal(
    derive([session("one-off", past, "planned", { programId: null })], { programId: null }).length,
    1,
  );
});

test("explicitly skipped future workout can be restored", () => {
  const skipped = session("future", "2026-12-11", "skipped");
  assert.equal(derive([skipped]).length, 0);
  assert.deepEqual(derive([{ ...skipped, status: "planned" }]), []);
});

test("revisions are evidence-backed, stable, ordered and clear", () => {
  const missed = session("missed", "2026-12-09", "planned");
  const overdue = session("overdue", "2026-12-08");
  const result = derive([missed, overdue, missed], { pendingRevisions: true });
  assert.deepEqual(
    result.map((d) => d.kind),
    ["pending-schedule-revision", "missed-required-work", "missed-required-work"],
  );
  assert.equal(result[0].date, null);
  assert.equal(result[0].to, "/programs/program-1?reviewSchedule=true");
  assert.equal(
    derive([], { pendingRevisions: true, now: new Date("2026-12-11") })[0].key,
    result[0].key,
  );
  assert.deepEqual(derive([]), []);
  assert.deepEqual(derive([], { programId: null, pendingRevisions: true }), []);
  assert.deepEqual(derive([overdue, missed], { pendingRevisions: true }), result);
});
