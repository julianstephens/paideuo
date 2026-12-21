import test from "node:test";
import assert from "node:assert/strict";
import { canvasDays, canAuthorWorkout, dayPage, dayDate } from "./microcycleCanvasModel.ts";
const workout = {
  key: "session-00000000-0000-4000-8000-000000000001",
  type: "workout",
  title: "Climb",
  notes: "",
  dayIndex: 2,
};
const days = [
  { dayIndex: 2, kind: "training", protectedRest: false },
  { dayIndex: 3, kind: "rest", protectedRest: true },
];
const tracks = [
  {
    key: "track",
    name: "Climbing",
    workoutKeys: [workout.key],
    repeatAssignments: [{ workoutKey: workout.key, ordinals: [1] }],
  },
];
test("canvas shows unplanned, protected rest and actual workout inclusion without inventing a schedule", () => {
  const cards = canvasDays(9, days, [workout], tracks, {}, 1, undefined, 2);
  assert.equal(cards.length, 9);
  assert.equal(cards[0].kind, "unspecified");
  assert.equal(cards[1].workouts[0].omitted, true);
  assert.equal(cards[2].kind, "protected_rest");
  assert.equal(
    canvasDays(9, days, [workout], tracks, {}, 1, undefined, 1)[1].workouts[0].omitted,
    false,
  );
});
test("authoring respects saved training classifications, protected rest and unsaved edits", () => {
  assert.equal(canAuthorWorkout(days[0], true, false), true);
  assert.equal(canAuthorWorkout(days[0], true, true), false);
  assert.equal(canAuthorWorkout(days[1], true, false), false);
  assert.equal(canAuthorWorkout(undefined, true, false), false);
  assert.equal(canAuthorWorkout(days[0], false, false), false);
  assert.equal(dayPage(9, 8), 1);
  assert.equal(dayDate("2027-03-10", 8), "2027-03-17");
});
