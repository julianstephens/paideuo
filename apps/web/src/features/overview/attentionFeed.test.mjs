import assert from "node:assert/strict";
import test from "node:test";
import { attentionFeed, attentionWindow } from "./attention.ts";

const now = new Date("2026-12-13T15:00:00Z");
const workout = (id, status = "planned") => ({
  id, programId: "p", status, timezone: "America/New_York", scheduledDate: "2026-12-10",
  prescription: { title: id, sessionType: "strength", components: [], ...(status === "completed" ? { requiredMeasurements: ["rpe"] } : {}) },
  completion: status === "completed" ? { completedDate: "2026-12-10" } : null,
});
const derive = (overrides = {}) => attentionFeed({
  scope: { status: "ready", programId: "p" }, calendar: { status: "ready", sessions: [] },
  revisions: { status: "ready", pending: false }, now, ...overrides,
});
test("42-day inclusive history crosses year and leap day", () => {
  assert.deepEqual(attentionWindow("2026-01-05"), { start: "2025-11-25", end: "2026-01-05" });
  assert.deepEqual(attentionWindow("2024-03-01"), { start: "2024-01-20", end: "2024-03-01" });
});
test("only fully known empty sources produce a ready empty feed", () => {
  assert.equal(derive().state, "ready");
  assert.equal(derive({ calendar: { status: "loading" } }).state, "partial");
  assert.equal(derive({ calendar: { status: "error" }, revisions: { status: "error" } }).state, "error");
  assert.equal(derive({ calendar: { status: "loading" }, revisions: { status: "loading" } }).state, "loading");
});
test("partial failure keeps independent actionable evidence", () => {
  const a = derive({ calendar: { status: "error" }, revisions: { status: "ready", pending: true } });
  assert.equal(a.state, "partial");
  assert.deepEqual(a.decisions.map(d => d.kind), ["pending-schedule-revision"]);
  assert.deepEqual(a.errors, ["workout records"]);
  const b = derive({ calendar: { status: "ready", sessions: [workout("x")] }, revisions: { status: "error" } });
  assert.equal(b.state, "partial");
  assert.deepEqual(b.decisions.map(d => d.kind), ["missed-required-work"]);
});
test("scope failure cannot leak decisions from a stale program", () => {
  const result = derive({ scope: { status: "error" }, calendar: { status: "ready", sessions: [workout("x")] }, revisions: { status: "ready", pending: true } });
  assert.equal(result.state, "error");
  assert.deepEqual(result.decisions, []);
});
test("standalone scope needs no revision query", () => {
  const result = derive({ scope: { status: "ready", programId: null }, revisions: { status: "error" },
    calendar: { status: "ready", sessions: [{ ...workout("one-off"), programId: null }, workout("foreign")] } });
  assert.equal(result.state, "ready");
  assert.deepEqual(result.decisions.map(d => d.sourceIds[0]), ["one-off"]);
});
test("revision, missing measurements, overdue order and deduplication", () => {
  const result = derive({ calendar: { status: "ready", sessions: [workout("overdue"), workout("record", "completed"), workout("overdue")] },
    revisions: { status: "ready", pending: true } });
  assert.deepEqual(result.decisions.map(d => d.kind), ["pending-schedule-revision", "incomplete-required-record", "missed-required-work"]);
});
