import assert from "node:assert/strict";
import { test } from "node:test";
import {
  copyPhaseComponents,
  expandRoutine,
  reorderPhaseComponents,
  removePhaseComponent,
  duplicateRoutineRound,
} from "./phaseRoutineComponents.ts";

const keys = () => {
  let i = 0;
  return () => "component-" + ++i;
};
const source = [
  { title: "Pull", durationMinutes: 2 },
  { title: "Push", targets: { sets: 2 } },
];
test("expand ordered rounds, isolate identities, respect component limit", () => {
  const makeKey = keys(),
    a = expandRoutine(source, "Circuit", 2, 4, makeKey),
    b = expandRoutine(source, "Circuit", 1, 4, makeKey);
  assert.deepEqual(
    a.map((c) => [c.title, c.routine.round]),
    [
      ["Pull", 1],
      ["Push", 1],
      ["Pull", 2],
      ["Push", 2],
    ],
  );
  assert.equal(new Set(a.map((c) => c.routine.id)).size, 1);
  assert.notEqual(a[0].routine.id, b[0].routine.id);
  assert.equal(new Set([...a, ...b].map((c) => c.key)).size, 6);
  const copy = copyPhaseComponents(a, makeKey);
  assert.notEqual(copy[0].routine.id, a[0].routine.id);
  assert.deepEqual(
    copy.map((c) => c.routine.round),
    [1, 1, 2, 2],
  );
  copy[1].targets.sets = 10;
  assert.equal(a[1].targets.sets, 2);
  assert.throws(() => expandRoutine(source, "Circuit", 3, 4, makeKey));
  assert.throws(() => expandRoutine(source, "Circuit", 1.5, 4, makeKey));
});
test("reordering keeps routine blocks intact and only reorders within a single round", () => {
  const a = expandRoutine(source, "Circuit", 2, 24, keys());
  const other = { key: "other", title: "Other" };
  const list = [...a, other];
  assert.deepEqual(reorderPhaseComponents(list, 1, 2), list);
  assert.deepEqual(reorderPhaseComponents(list, 0, 1), [a[1], a[0], a[2], a[3], other]);
  assert.deepEqual(reorderPhaseComponents(list, 2, 4), [other, ...a]);
  assert.deepEqual(reorderPhaseComponents(list, 4, 1), [other, ...a]);
  assert.deepEqual(removePhaseComponent(list, a[0].key, true), [other]);
  const remaining = removePhaseComponent(removePhaseComponent(list, a[0].key), a[1].key);
  assert.deepEqual(
    remaining.slice(0, 2).map((c) => c.routine.round),
    [1, 1],
  );
});

test("duplicate an edited round into the same placement without altering existing occurrences", () => {
  const makeKey = keys(),
    a = expandRoutine(source, "Circuit", 2, 24, makeKey);
  const other = { key: "other", title: "Other" };
  const next = duplicateRoutineRound([...a, other], a[0].key, makeKey);
  assert.deepEqual(next.slice(0, 4), a);
  assert.equal(next[6], other);
  assert.deepEqual(
    next.slice(4, 6).map((c) => [c.title, c.routine.id, c.routine.round]),
    [
      ["Pull", a[0].routine.id, 3],
      ["Push", a[0].routine.id, 3],
    ],
  );
  assert.equal(new Set(next.map((c) => c.key)).size, 7);
});
