import { test } from "node:test";
import assert from "node:assert/strict";
import { timelineWindow, timelineDate } from "./phaseTimelineWindow.ts";

test("eight-cycle desktop timeline reserves a proportional label column without a width cap", () => {
  const full = timelineWindow(1200, 12, 0);
  assert.equal(full.pageSize, 8);
  assert.equal(full.end, 8);
  assert.equal(full.labelWidth, 240);
  assert.equal(timelineWindow(1200, 1, 0).labelWidth, full.labelWidth);
  assert.equal("maxWidth" in timelineWindow(1200, 1, 0), false);
  assert.equal(timelineWindow(1200, 10, 8).end, 10);
});
test("narrow workspace page size follows available space and can reach every cycle", () => {
  for (const width of [200, 320, 390, 700, 950, 1200]) {
    let offset = 0;
    const shown = [];
    while (offset < 17) {
      const page = timelineWindow(width, 17, offset);
      assert.ok(page.pageSize >= 1 && page.pageSize <= 8);
      assert.ok(page.labelWidth < width);
      for (let i = page.start; i < page.end; i++) shown.push(i);
      offset = page.end;
    }
    assert.deepEqual(
      shown,
      Array.from({ length: 17 }, (_, i) => i),
    );
  }
  assert.equal(timelineWindow(320, 17, 99).start, 16);
  assert.equal(timelineDate("2027-01-04"), "Jan 4");
});
