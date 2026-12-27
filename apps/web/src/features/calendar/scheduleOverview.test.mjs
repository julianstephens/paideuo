import assert from "node:assert/strict";
import { test } from "node:test";
import {
  adjustmentCandidate,
  overviewDayContexts,
  overviewRestDates,
  updateScheduleCard,
} from "./scheduleOverview.ts";
import { daySessionGroups, orderDaySessions, scheduleAdjustment } from "./schedulePlanning.ts";

const day = "2026-12-26";
const am = {
  id: "v2-runtime:am",
  programId: "a",
  status: "planned",
  sessionType: "strength",
  trainingPeriod: "am",
  scheduledDate: day,
  revision: "old",
};
const pm = { ...am, id: "v2-runtime:pm", trainingPeriod: "pm" };
test("compact cards retain ordering and cannot grant authoring authority", () => {
  assert.deepEqual(orderDaySessions([pm, am]), [am, pm]);
  assert.deepEqual(
    daySessionGroups([pm, am]).groups.map((g) => g.period),
    ["am", "pm"],
  );
  assert.equal(adjustmentCandidate(am, day), true);
  assert.equal(adjustmentCandidate(am, "2026-12-27"), false);
  assert.equal(scheduleAdjustment(am, []), undefined);
  assert.equal(adjustmentCandidate({ ...am, status: "completed" }, day), false);
});
test("cycle context uses full cycle indices from clipped dates and only explicit rest days", () => {
  const cycle = {
    programId: "a",
    cycleKey: "c",
    cycleIndex: 8,
    dayCount: 9,
    days: [
      { date: day, day: 6, protectedRest: false },
      { date: "2026-12-27", day: 7, protectedRest: true },
    ],
  };
  const overview = { cycles: [cycle], restDays: [{ date: "2026-12-27" }] };
  assert.equal(overviewDayContexts(overview, day)[0].day.day, 6);
  assert.equal(overviewDayContexts(overview, day)[0].cycle.cycleIndex, 8);
  assert.deepEqual([...overviewRestDates(overview)], ["2026-12-27"]);
});
test("execution acknowledgement patches only presentation fields and revision", () => {
  const state = {
    revision: "new",
    status: "completed",
    completion: { completedDate: day, actualDurationMin: 42, sessionRpe: 7 },
    sessionLoad: 294,
    componentResults: [{ private: "full evidence" }],
  };
  const result = updateScheduleCard(am, state);
  assert.equal(result.revision, "new");
  assert.equal(result.actualDurationMin, 42);
  assert.equal(result.sessionRpe, 7);
  assert.equal(result.sessionLoad, 294);
  assert.equal(result.id, am.id);
  assert.ok(!("componentResults" in result));
  assert.ok(!("completion" in result));
  assert.equal(
    updateScheduleCard(result, { ...state, status: "planned", completion: null, sessionLoad: null })
      .actualDurationMin,
    null,
  );
});
