import assert from "node:assert/strict";
import test from "node:test";
import { retrospectiveTiming } from "./retrospectiveTiming.ts";

const start = "2026-12-14T07:00";
const end = "2026-12-14T09:00";
const later = new Date("2026-12-14T12:00").getTime();
const window = {
  startedAt: new Date(start).getTime(),
  stoppedAt: new Date(end).getTime(),
  sections: [],
};

test("backfilled timing uses the actual earlier interval, not the time of recording", () => {
  assert.deepEqual(retrospectiveTiming(start, end, "", later), { timing: window });
  assert.deepEqual(retrospectiveTiming(start, end, "90", later), {
    timing: { ...window, activeDurationMs: 90 * 60_000 },
  });
  assert.deepEqual(retrospectiveTiming("", "", "90", later), {});
  assert.deepEqual(retrospectiveTiming(start, end, "90", later, 90 * 60_000 + 500), {
    timing: { ...window, activeDurationMs: 90 * 60_000 + 500 },
  });
});

test("partial, reversed, invalid, future, and overlong windows cannot be saved", () => {
  for (const [a, b] of [
    [start, ""],
    ["", end],
    [end, start],
    [start, start],
    ["2026-02-30T07:00", end],
    [start, "2026-12-14T12:01"],
    ["2026-12-14T00:00", end],
  ])
    assert.ok(retrospectiveTiming(a, b, "", later).error, a + " -> " + b);
  for (const duration of ["121", "-1", "1.5", "bad"])
    assert.ok(retrospectiveTiming(start, end, duration, later).error);
});
