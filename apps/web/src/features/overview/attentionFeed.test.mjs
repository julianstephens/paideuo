import assert from "node:assert/strict";
import test from "node:test";
import { attentionFeed } from "./attention.ts";

const now = new Date("2026-12-13T15:00:00Z");
const workout = (id, status = "planned") => ({
  id,
  programId: "p",
  status,
  timezone: "America/New_York",
  scheduledDate: "2026-12-10",
  prescription: {
    title: id,
    sessionType: "strength",
    components: [],
    ...(status === "completed" ? { requiredMeasurements: ["rpe"] } : {}),
  },
  completion: status === "completed" ? { completedDate: "2026-12-10" } : null,
});
const derive = (overrides = {}) =>
  attentionFeed({
    scope: { status: "ready", programId: "p" },
    calendar: { status: "ready", sessions: [] },
    revisions: { status: "ready", pending: false },
    now,
    ...overrides,
  });
test("only fully known empty sources produce a ready empty feed", () => {
  assert.equal(derive().state, "ready");
  assert.equal(derive({ calendar: { status: "loading" } }).state, "partial");
  assert.equal(
    derive({ calendar: { status: "error" }, revisions: { status: "error" } }).state,
    "error",
  );
  assert.equal(
    derive({ calendar: { status: "loading" }, revisions: { status: "loading" } }).state,
    "loading",
  );
});
test("partial failure keeps independent actionable evidence", () => {
  const a = derive({
    calendar: { status: "error" },
    revisions: { status: "ready", pending: true },
  });
  assert.equal(a.state, "partial");
  assert.deepEqual(
    a.decisions.map((d) => d.kind),
    ["pending-schedule-revision"],
  );
  assert.deepEqual(a.errors, ["workout records"]);
  const b = derive({
    calendar: { status: "ready", sessions: [workout("x")] },
    revisions: { status: "error" },
  });
  assert.equal(b.state, "partial");
  assert.deepEqual(
    b.decisions.map((d) => d.kind),
    ["missed-required-work"],
  );
});
test("scope failure cannot leak decisions from a stale program", () => {
  const result = derive({
    scope: { status: "error" },
    calendar: { status: "ready", sessions: [workout("x")] },
    revisions: { status: "ready", pending: true },
  });
  assert.equal(result.state, "error");
  assert.deepEqual(result.decisions, []);
});
test("standalone scope needs no revision query", () => {
  const result = derive({
    scope: { status: "ready", programId: null },
    revisions: { status: "error" },
    calendar: {
      status: "ready",
      sessions: [{ ...workout("one-off"), programId: null }, workout("foreign")],
    },
  });
  assert.equal(result.state, "ready");
  assert.deepEqual(
    result.decisions.map((d) => d.sourceIds[0]),
    ["one-off"],
  );
});
test("revision, missing measurements, overdue order and deduplication", () => {
  const result = derive({
    calendar: {
      status: "ready",
      sessions: [workout("overdue"), workout("record", "completed"), workout("overdue")],
    },
    revisions: { status: "ready", pending: true },
  });
  assert.deepEqual(
    result.decisions.map((d) => d.kind),
    ["pending-schedule-revision", "incomplete-required-record", "missed-required-work"],
  );
});

test("unresolved decisions survive arbitrary age; unknown cues are separate from decisions", () => {
  const old = { ...workout("old"), scheduledDate: "2020-01-01" };
  const uncertain = {
    ...workout("uncertain", "completed"),
    prescription: {
      title: "Cycle",
      sessionType: "aerobic",
      components: [
        {
          key: "bike",
          name: "Bike",
          samplingProtocol: { kind: "cycling_endurance", requiredCueMeasurements: ["watts"] },
        },
      ],
    },
  };
  const result = derive({ calendar: { status: "ready", sessions: [old, uncertain] } });
  assert.deepEqual(
    result.decisions.map((d) => d.sourceIds[0]),
    ["old"],
  );
  assert.equal(result.indeterminate.length, 1);
  assert.equal(result.indeterminate[0].sessionId, "uncertain");
  assert.equal(
    derive({
      calendar: {
        status: "ready",
        sessions: [
          { ...old, status: "skipped" },
          { ...uncertain, componentResults: [{ componentKey: "bike", durationMin: 0 }] },
        ],
      },
    }).indeterminate.length,
    0,
  );
});
