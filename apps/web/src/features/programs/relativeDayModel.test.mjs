import test from "node:test";
import assert from "node:assert/strict";
import {
  commandFor,
  dayChanges,
  inspectRelativeDayPreview,
  choiceFor,
} from "./relativeDayModel.ts";
const command = commandFor("nine", 9, {
  1: "training",
  2: "mixed",
  3: "protected_rest",
  6: "rest",
  8: "unspecified",
});
const before = [{ dayIndex: 1, kind: "rest", protectedRest: false }];
const valid = () => ({
  programId: "p",
  cycleKey: "nine",
  durationDays: 9,
  instanceCount: 3,
  previewHash: "a".repeat(64),
  command,
  changes: dayChanges(before, command.days).map((c) => ({
    ...c,
    firstDate: "2027-01-01",
    lastDate: "2027-01-19",
  })),
  affectedOccurrences: 12,
});
test("explicit rest and protected rest remain distinct; unspecified is omitted", () => {
  assert.deepEqual(
    command.days.map((d) => [d.dayIndex, choiceFor(d)]),
    [
      [1, "training"],
      [2, "mixed"],
      [3, "protected_rest"],
      [6, "rest"],
    ],
  );
  assert.equal(dayChanges(command.days, []).length, 4);
  assert.equal(dayChanges(command.days, command.days).length, 0);
});
test("review requires the authoritative command, changes, dates and repeat count", () => {
  assert.equal(inspectRelativeDayPreview(valid(), "p", 9, command, before).affectedOccurrences, 12);
  for (const invalid of [
    { ...valid(), programId: "other" },
    { ...valid(), affectedOccurrences: 11 },
    { ...valid(), command: { ...command, days: [] } },
    { ...valid(), changes: valid().changes.map((c) => ({ ...c, firstDate: "2027-02-30" })) },
    { ...valid(), previewHash: undefined },
  ])
    assert.throws(() => inspectRelativeDayPreview(invalid, "p", 9, command, before));
});
