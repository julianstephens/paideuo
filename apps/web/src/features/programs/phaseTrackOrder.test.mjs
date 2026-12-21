import { test } from "node:test";
import assert from "node:assert/strict";
import { moveTrack, orderedTracks } from "./phaseTrackOrder.ts";
import { matrixRows, copyMatrixCells, pasteMatrixCells } from "./phaseMatrixClipboard.ts";

test("move before and after destinations without mutating the source", () => {
  const keys = ["a", "b", "c"];
  assert.deepEqual(moveTrack(keys, "c", "a", false), ["c", "a", "b"]);
  assert.deepEqual(moveTrack(keys, "a", "c", true), ["b", "c", "a"]);
  assert.equal(moveTrack(keys, "a", "b", false), keys);
  assert.equal(moveTrack(keys, "a", "", true), keys);
  assert.deepEqual(keys, ["a", "b", "c"]);
});
test("ordered rows, clipboard and paste all use the same track order", () => {
  const pattern = {
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [{ key: "original", type: "workout", title: "Technique", notes: "" }],
      },
    ],
    tracks: [
      { key: "a", name: "Climbing", workoutKeys: ["original"] },
      { key: "b", name: "Strength", workoutKeys: [] },
    ],
    trackOrder: ["b", "a"],
  };
  assert.deepEqual(
    orderedTracks(pattern).map((t) => t.key),
    ["b", "a"],
  );
  assert.deepEqual(
    matrixRows(pattern).map((t) => t.key),
    ["b", "a", ""],
  );
  const clip = copyMatrixCells(pattern, [{ row: 1, day: 1 }]);
  const saved = pasteMatrixCells(pattern, clip, [{ row: 0, day: 2 }], 8, 1, () => "new").pattern;
  assert.deepEqual(saved.trackOrder, ["b", "a"]);
  assert.deepEqual(saved.tracks.find((t) => t.key === "b").workoutKeys, ["new"]);
});
