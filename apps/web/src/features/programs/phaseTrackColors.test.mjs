import test from "node:test";
import assert from "node:assert/strict";
import { trackColorMap, colorForTrack, unassignedColor } from "./phaseTrackColors.ts";

test("mockup track colors are independent of display or phase ordering", () => {
  const names = ["Climbing", "Strength & Conditioning", "Conditioning", "Mobility"];
  const palette = trackColorMap(names);
  assert.equal(colorForTrack(palette, "Climbing").id, "teal");
  assert.equal(colorForTrack(palette, "Strength & Conditioning").id, "indigo");
  assert.equal(colorForTrack(palette, "Conditioning").id, "amber");
  assert.deepEqual(trackColorMap([...names].reverse()), palette);
  assert.equal(colorForTrack(palette, " CLIMBING ").id, "teal");
  assert.equal(colorForTrack(palette, "").id, unassignedColor.id);
});

test("custom tracks do not collide with assigned colors until the palette is exhausted", () => {
  const names = [
    "Climbing",
    "Strength",
    "Conditioning",
    "Finger strength",
    "Technique",
    "Balance",
    "Recovery",
    "Mobility",
    "Power",
  ];
  const palette = trackColorMap(names);
  assert.equal(new Set([...palette.values()].map((c) => c.id)).size, 9);
  assert.equal(trackColorMap([...names, "Skills"]).size, 10);
  for (const color of trackColorMap([...names, "Skills"]).values())
    assert.ok(color.light && color.dark);
});
