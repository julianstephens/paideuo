/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const test = require("node:test");
const { componentAdherence } = require("./component-adherence.cjs");
const { componentAdherence: schema, matches } = require("./nutrition-contracts.cjs");
const component = (key, classification = "strength", optional = false) => ({
  key,
  name: key || "Historic",
  classification,
  optional,
});
const outcome = (componentKey, status) => ({
  componentKey,
  status,
  resolvedAt: status === "unresolved" ? null : 10,
});
const session = (id, status, components, declarations, date = "2026-12-01", extra = {}) => ({
  id,
  status,
  today: "2026-12-02",
  scheduledDate: date,
  prescription: { title: id, components, ...extra },
  componentExecutions: declarations,
  componentResults: [{ componentKey: components[0]?.key, sets: 1 }],
});

test("rates use distinct explicitly resolved required components; coverage separates unknown and unresolved", () => {
  const mixed = session(
    "mixed",
    "completed",
    [
      component("round1"),
      component("round2"),
      component("interval", "aerobic"),
      component("unresolved"),
      component("unknown"),
      component("bonus", "mobility", true),
    ],
    [
      outcome("round1", "completed_as_prescribed"),
      outcome("round2", "modified"),
      outcome("interval", "skipped"),
      outcome("unresolved", "unresolved"),
      outcome("bonus", "completed_as_prescribed"),
    ],
  );
  mixed.prescription.components[2].targets = { segments: [{ type: "recovery" }] };
  const report = componentAdherence([
    mixed,
    mixed,
    session("legacy", "completed", [component("round1"), component(null)]),
    session("skip-parent", "skipped", [component("a")]),
    session("overdue", "planned", [component("a")]),
    session("today", "planned", [component("a")], undefined, "2026-12-02"),
    session("future", "planned", [component("a")], undefined, "2026-12-03"),
    session("rest", "rest", [component("a")]),
    session(
      "optional-workout",
      "completed",
      [component("a")],
      [outcome("a", "modified")],
      undefined,
      { optional: true },
    ),
  ]);
  assert.deepEqual(
    Object.fromEntries(Object.entries(report).filter(([k]) => !["groups", "sources"].includes(k))),
    {
      scheduled: 11,
      due: 9,
      notDue: 2,
      completedAsPrescribed: 1,
      modified: 1,
      skipped: 1,
      unresolved: 1,
      unknown: 5,
      resolved: 3,
      declared: 4,
      participation: 2 / 3,
      adherence: 1 / 3,
      statusCoverage: 4 / 9,
    },
  );
  assert.deepEqual(
    report.groups.map((g) => [g.name, g.resolved]),
    [
      ["strength", 2],
      ["aerobic intervals", 1],
    ],
  );
  assert.deepEqual(
    report.sources.map((s) => s.sessionId),
    ["mixed", "legacy", "skip-parent", "overdue"],
  );
  assert.deepEqual(
    report.sources[0].components.map((c) => [c.componentKey, c.status]),
    [
      ["round1", "completed_as_prescribed"],
      ["round2", "modified"],
      ["interval", "skipped"],
      ["unresolved", "unresolved"],
      ["unknown", "unknown"],
    ],
  );
  assert.equal(report.sources[1].components[1].componentKey, null);
  assert.equal(matches(schema, report), true);
});

test("zero resolved is not zero adherence; explicit skip is zero, correction and clear change only lifecycle", () => {
  const workout = session("s", "completed", [component("a")]);
  const old = componentAdherence([workout]);
  assert.equal(old.adherence, null);
  assert.equal(old.participation, null);
  assert.equal(old.statusCoverage, 0);
  workout.componentExecutions = [outcome("a", "unresolved")];
  const unresolved = componentAdherence([workout]);
  assert.equal(unresolved.adherence, null);
  assert.equal(unresolved.statusCoverage, 1);
  workout.componentExecutions = [outcome("a", "skipped")];
  const skipped = componentAdherence([workout]);
  assert.equal(skipped.adherence, 0);
  assert.equal(skipped.participation, 0);
  workout.componentExecutions = [];
  assert.deepEqual(componentAdherence([workout]), old);
  workout.status = "planned";
  workout.scheduledDate = workout.today;
  assert.equal(componentAdherence([workout]).statusCoverage, null);
  assert.equal(componentAdherence([]).adherence, null);
});
