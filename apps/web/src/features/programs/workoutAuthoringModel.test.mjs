import test from "node:test";
import assert from "node:assert/strict";
import {
  inspectWorkouts,
  normalizedWorkouts,
  inspectWorkoutPreview,
  sameWorkouts,
} from "./workoutAuthoringModel.ts";
const workout = {
  key: "session-00000000-0000-4000-8000-000000000001",
  type: "workout",
  title: "Strength",
  notes: "Form focus",
};
const command = { cycleKey: "micro", dayIndex: 2, workouts: [workout] };
const preview = {
  programId: "p",
  command,
  before: [],
  after: [workout],
  repeatCount: 2,
  firstDate: "2027-01-02",
  lastDate: "2027-01-11",
  previewHash: "a".repeat(64),
};
test("draft workout normalization preserves identity and rejects unsupported data", () => {
  assert.deepEqual(
    normalizedWorkouts([{ ...workout, title: " Strength ", notes: " Form focus " }]),
    [workout],
  );
  assert.equal(sameWorkouts([workout], [{ ...workout, title: "Climbing" }]), false);
  for (const invalid of [
    [workout, workout],
    [{ ...workout, title: "" }],
    [{ ...workout, binding: {} }],
    [{ ...workout, key: "x" }],
  ])
    assert.throws(() => inspectWorkouts(invalid));
});
test("workout preview verifies reviewed list and identity before confirmation", () => {
  assert.equal(inspectWorkoutPreview(preview, "p", command, []).repeatCount, 2);
  for (const invalid of [
    { ...preview, programId: "other" },
    { ...preview, after: [] },
    { ...preview, firstDate: "2027-02-30" },
    { ...preview, command: { ...command, dayIndex: 3 } },
    { ...preview, repeatCount: 0 },
    { ...preview, before: [workout] },
  ])
    assert.throws(() => inspectWorkoutPreview(invalid, "p", command, []));
});
