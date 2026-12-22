import assert from "node:assert/strict";
import { test } from "node:test";
import { copyMatrixCells, pasteMatrixCells, selectMatrixCell } from "./phaseMatrixClipboard.ts";

const source = () => ({
  days: [
    {
      dayIndex: 1,
      kind: "training",
      protectedRest: false,
      workouts: [{ key: "original", type: "workout", title: "Technique", notes: "Footwork" }],
    },
    {
      dayIndex: 2,
      kind: "training",
      protectedRest: false,
      workouts: [{ key: "second", type: "workout", title: "Strength", notes: "" }],
    },
    { dayIndex: 3, kind: "rest", protectedRest: true, workouts: [] },
  ],
  tracks: [
    {
      key: "climb",
      name: "Climbing",
      workoutKeys: ["original"],
      repeatAssignments: [{ workoutKey: "original", ordinals: [2] }],
    },
    { key: "strength", name: "Strength", workoutKeys: ["second"] },
  ],
});
const keys = () => {
  let n = 0;
  return () => "copy-" + ++n;
};

test("shift selects a rectangle; ctrl toggles independent cells", () => {
  const initial = selectMatrixCell(undefined, { row: 0, day: 1 }, false, false);
  const range = selectMatrixCell(initial, { row: 1, day: 2 }, true, false);
  assert.deepEqual(range.cells, [
    { row: 0, day: 1 },
    { row: 0, day: 2 },
    { row: 1, day: 1 },
    { row: 1, day: 2 },
  ]);
  assert.equal(selectMatrixCell(range, { row: 0, day: 2 }, false, true).cells.length, 3);
  assert.equal(selectMatrixCell(range, { row: 1, day: 4 }, false, true).cells.length, 5);
});

test("single copied cell broadcasts to selected targets, preserves notes/repeats, and creates new identities", () => {
  const original = source(),
    before = JSON.stringify(original);
  const clipboard = copyMatrixCells(original, [{ row: 0, day: 1 }]);
  const result = pasteMatrixCells(
    original,
    clipboard,
    [
      { row: 0, day: 2 },
      { row: 1, day: 4 },
    ],
    8,
    2,
    keys(),
  );
  assert.equal(result.count, 2);
  assert.equal(JSON.stringify(original), before);
  assert.deepEqual(
    result.pattern.days[1].workouts.map((w) => w.key),
    ["second", "copy-1"],
  );
  assert.equal(result.pattern.days[3].workouts[0].notes, "Footwork");
  assert.deepEqual(result.pattern.tracks[1].repeatAssignments, [
    { workoutKey: "copy-2", ordinals: [2] },
  ]);
});

test("range paste preserves sparse offsets and does not overwrite existing sessions", () => {
  const original = source();
  const clipboard = copyMatrixCells(original, [
    { row: 0, day: 1 },
    { row: 0, day: 2 },
    { row: 1, day: 2 },
  ]);
  const result = pasteMatrixCells(original, clipboard, [{ row: 0, day: 4 }], 8, 2, keys());
  assert.equal(result.count, 2);
  assert.equal(result.pattern.days.find((d) => d.dayIndex === 4)?.workouts[0].title, "Technique");
  assert.equal(result.pattern.days.find((d) => d.dayIndex === 5)?.workouts[0].title, "Strength");
  assert.throws(
    () => pasteMatrixCells(original, clipboard, [{ row: 1, day: 8 }], 8, 2, keys()),
    /does not fit/,
  );
  assert.throws(
    () =>
      pasteMatrixCells(
        original,
        clipboard,
        [
          { row: 0, day: 4 },
          { row: 0, day: 6 },
        ],
        8,
        2,
        keys(),
      ),
    /one starting cell/,
  );
});

test("rest, incompatible repeats and capacity reject all placements before allocating identities", () => {
  const original = source(),
    clipboard = copyMatrixCells(original, [{ row: 0, day: 1 }]);
  let alloc = 0;
  const key = () => String(++alloc);
  assert.throws(
    () =>
      pasteMatrixCells(
        original,
        clipboard,
        [
          { row: 0, day: 4 },
          { row: 0, day: 3 },
        ],
        8,
        2,
        key,
      ),
    /rest days/,
  );
  assert.throws(
    () => pasteMatrixCells(original, clipboard, [{ row: 0, day: 4 }], 8, 1, key),
    /Repeat selections/,
  );
  assert.throws(
    () => pasteMatrixCells(original, clipboard, [{ row: 2, day: 4 }], 8, 2, key),
    /Repeat selections/,
  );
  original.days[1].workouts = Array.from({ length: 12 }, (_, i) => ({
    key: String(i),
    type: "workout",
    title: "Existing",
    notes: "",
  }));
  assert.throws(
    () => pasteMatrixCells(original, clipboard, [{ row: 0, day: 2 }], 8, 2, key),
    /12 sessions/,
  );
  assert.equal(alloc, 0);
});

test("copying session details retains component order and allocates independent identities", () => {
  const pattern = source();
  const details = {
    priority: "optional",
    sessionType: "strength",
    durationMinutes: 90,
    durationMaxMinutes: 120,
    plannedIntensity: "hard",
    plannedRpeMin: 6,
    plannedRpeMax: 8,
    requiredMeasurements: ["rpe"],
    components: [
      {
        key: "component-original",
        title: "Warm-up",
        routine: { id: "original-routine", name: "Circuit", round: 1 },
        durationMinutes: 15,
        durationMaxMinutes: 20,
        exerciseId: "abc123456789012",
        classification: "strength",
        targets: { sets: 3, load: { value: 20, unit: "kg" } },
      },
      {
        key: "component-second",
        title: "Practice",
        routine: { id: "original-routine", name: "Circuit", round: 2 },
      },
    ],
  };
  Object.assign(pattern.days[0].workouts[0], details);
  const clipboard = copyMatrixCells(pattern, [{ row: 0, day: 1 }]);
  const pasted = pasteMatrixCells(
    pattern,
    clipboard,
    [
      { row: 0, day: 4 },
      { row: 0, day: 5 },
    ],
    8,
    2,
    keys(),
  ).pattern;
  const copies = pasted.days.slice(-2).map((d) => d.workouts[0]);
  assert.deepEqual(
    copies.map((w) => w.components.map((c) => c.title)),
    [
      ["Warm-up", "Practice"],
      ["Warm-up", "Practice"],
    ],
  );
  assert.ok(copies.every((w) => w.priority === "optional" && w.durationMinutes === 90));
  assert.ok(
    copies.every(
      (w) =>
        w.durationMaxMinutes === 120 &&
        w.plannedIntensity === "hard" &&
        w.plannedRpeMin === 6 &&
        w.plannedRpeMax === 8 &&
        w.requiredMeasurements[0] === "rpe" &&
        w.components[0].durationMaxMinutes === 20,
    ),
  );
  assert.equal(new Set(copies.flatMap((w) => w.components.map((c) => c.key))).size, 4);
  assert.equal(pattern.days[0].workouts[0].components[0].key, "component-original");
  assert.deepEqual(
    copies.map((w) => w.components.map((c) => c.routine.round)),
    [
      [1, 2],
      [1, 2],
    ],
  );
  assert.ok(copies.every((w) => w.components[0].routine.id === w.components[1].routine.id));
  assert.equal(
    new Set(["original-routine", ...copies.map((w) => w.components[0].routine.id)]).size,
    3,
  );
  assert.ok(
    copies.every(
      (w) =>
        w.sessionType === "strength" &&
        w.components[0].exerciseId === "abc123456789012" &&
        w.components[0].targets.load.value === 20,
    ),
  );
  copies[0].components[0].targets.load.value = 99;
  assert.equal(copies[1].components[0].targets.load.value, 20);
  assert.equal(pattern.days[0].workouts[0].components[0].targets.load.value, 20);
});
