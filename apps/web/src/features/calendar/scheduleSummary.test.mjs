import test from "node:test";
import assert from "node:assert/strict";
import { scheduleSummary } from "./scheduleSummary.ts";
import { sessionCalendarUrl, selectedCalendarSession } from "./session-links.ts";

const session = (id, scheduledDate, status, sessionType = "strength", manuallyMoved = false) => ({
  id,
  scheduledDate,
  status,
  prescription: { sessionType },
  manuallyMoved,
});

test("rest days count once and never inflate planned workout counts", () => {
  const sessions = [
    session("a", "2026-12-07", "planned"),
    session("b", "2026-12-08", "completed"),
    session("c", "2026-12-09", "rest", "rest"),
    session("d", "2026-12-09", "rest", "rest"),
    session("e", "2026-12-10", "skipped"),
    session("f", "2026-12-11", "planned", "rest"),
    session("g", "2026-12-12", "planned", "strength", true),
  ];
  const summary = scheduleSummary(sessions);
  assert.equal(summary.plannedCount, 2);
  assert.equal(summary.restCount, 2);
  assert.deepEqual(
    summary.moved.map((s) => s.id),
    ["g"],
  );
});

test("month summary excludes neighboring month calendar cells", () => {
  const sessions = [
    session("a", "2026-11-30", "planned"),
    session("b", "2026-12-01", "planned"),
    session("c", "2027-01-01", "rest", "rest"),
  ];
  const summary = scheduleSummary(sessions, "2026-12");
  assert.equal(summary.plannedCount, 1);
  assert.equal(summary.restCount, 0);
  assert.deepEqual(
    summary.sessions.map((s) => s.id),
    ["b"],
  );
});

test("session links preserve civil date and exact session identity", () => {
  const url = new URL(sessionCalendarUrl("2026-12-31", "session/1"), "https://example.com");
  assert.equal(url.pathname, "/schedule");
  assert.equal(url.searchParams.get("view"), "week");
  assert.equal(url.searchParams.get("date"), "2026-12-31");
  assert.equal(
    selectedCalendarSession([{ id: "other" }, { id: "session/1" }], url.searchParams)?.id,
    "session/1",
  );
  assert.equal(selectedCalendarSession([], url.searchParams), undefined);
});
