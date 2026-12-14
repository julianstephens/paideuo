import test from "node:test";
import assert from "node:assert/strict";
import { yearTimeline, plannedStructure } from "./timeline.ts";

test("cross-year spans are clipped to the visible year", () => {
  const timeline = yearTimeline(2026);
  assert.equal(timeline.columns, 365);
  assert.equal(timeline.place({ start: "2025-12-28", end: "2026-01-04" }), "1 / 5");
  assert.equal(timeline.place({ start: "2026-12-30", end: "2027-01-04" }), "364 / 366");
  assert.equal(timeline.visible({ start: "2027-01-01", end: "2027-01-10" }), false);
});
test("month and quarter zoom retain civil-day positioning", () => {
  assert.equal(yearTimeline(2024, 0, 2).columns, 29);
  assert.equal(yearTimeline(2026, 2).columns, 91);
  assert.equal(yearTimeline(2026, 0, 2).place({ start: "2026-01-30", end: "2026-02-03" }), "1 / 4");
});
test("structure counts overlapping programs separately and excludes outside-year weeks", () => {
  const week = (id, start, end, recovery = false) => ({ id, start, end, recovery });
  const block = (id, weeks) => ({ id, start: "2025-12-29", end: "2026-01-11", weeks });
  const program = (id, blocks) => ({ id, start: "2025-12-29", end: "2026-01-11", blocks });
  const a = program("a", [
    block("a1", [
      week("w1", "2025-12-29", "2026-01-04", true),
      week("w2", "2026-01-05", "2026-01-11"),
      week("old", "2025-12-22", "2025-12-28"),
    ]),
  ]);
  const b = program("b", [block("b1", [week("w3", "2025-12-29", "2026-01-04")])]);
  assert.deepEqual(plannedStructure([a, b], 2026), { blocks: 2, weeks: 3, recoveryWeeks: 1 });
  assert.deepEqual(plannedStructure([], 2026), { blocks: 0, weeks: 0, recoveryWeeks: 0 });
});
