/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { previewRevision } = require("./program-model-v2-revision-preview.cjs");
const first = {
  identity: "primary:limit:1",
  occurrenceId: "primary:micro:day1:1",
  trackKey: "primary",
  originalLocalDate: "2027-01-04",
  plannedLocalDate: "2027-01-04",
  schedulingPolicy: "sequential",
  prescriptionVersion: 2,
  prescriptionSnapshot: { title: "Limit" },
  activeRange: { start: "2027-01-01", end: "2027-01-20" },
  cycleRange: { start: "2027-01-01", end: "2027-01-09" },
  constraints: {},
  dependencies: [],
};
const saturday = {
  ...first,
  identity: "sat:strength:1",
  occurrenceId: "sat:calendar:1",
  trackKey: "sat",
  plannedLocalDate: "2027-01-09",
  originalLocalDate: "2027-01-09",
  schedulingPolicy: "fixed",
  cycleRange: undefined,
};
const projection = () => ({
  range: { start: "2027-01-01", end: "2027-01-20" },
  prescriptionContributions: [{ ...first }, { ...saturday }],
  conflicts: [],
  unknown: [],
  warnings: [],
});
const invoke = (overrides = {}) =>
  previewRevision({
    projection: projection(),
    command: {
      kind: "move",
      contributionIdentity: first.identity,
      toLocalDate: "2027-01-06",
      reason: "Training conflict",
    },
    evidence: [
      { identity: first.identity, state: "planned" },
      { identity: saturday.identity, state: "planned" },
    ],
    currentRevision: "rev123",
    expectedRevision: "rev123",
    todayLocalDate: "2027-01-03",
    ...overrides,
  });
test("intentional move returns deterministic before/after, without shifting Saturday", () => {
  const before = projection();
  const r = invoke({ projection: before });
  assert.equal(r.ready, true);
  assert.deepEqual(
    r.changes.map((x) => x.identity),
    [first.identity],
  );
  assert.equal(r.changes[0].after.plannedLocalDate, "2027-01-06");
  assert.equal(before.prescriptionContributions[0].plannedLocalDate, "2027-01-04");
  assert.equal(before.prescriptionContributions[1].plannedLocalDate, "2027-01-09");
  assert.deepEqual(r, invoke());
  assert.equal(r.requiresExplicitConfirmation, true);
});
test("fixed occurrence needs explicit request but never moves on its own", () => {
  const r = invoke({
    command: { kind: "postpone", contributionIdentity: saturday.identity, postponeDays: 1 },
  });
  assert.equal(r.ready, true);
  assert.deepEqual(
    r.changes.map((c) => c.identity),
    [saturday.identity],
  );
});
test("stale revision blocks preview even before evaluating requested move", () => {
  const r = invoke({ expectedRevision: "outdated" });
  assert.equal(r.ready, false);
  assert.equal(r.conflicts[0].code, "stale_revision");
  assert.deepEqual(r.changes, []);
});
test("completed, skipped and deleted evidence is immutable", () => {
  for (const state of ["completed", "skipped", "deleted"]) {
    const r = invoke({ evidence: [{ identity: first.identity, state }] });
    assert.equal(r.ready, false);
    assert.ok(r.conflicts.some((c) => c.code === "immutable_execution_or_deletion"));
  }
});
test("unknown historical evidence is blocking, not treated as a safe draft", () => {
  const r = invoke({ evidence: [] });
  assert.equal(r.ready, false);
  assert.equal(r.conflicts[0].code, "historical_evidence_unverified");
});
test("past published work and past target dates remain protected", () => {
  assert.ok(
    invoke({ todayLocalDate: "2027-01-05" }).conflicts.some(
      (c) => c.code === "historical_planned_date",
    ),
  );
  assert.ok(
    invoke({
      command: { kind: "move", contributionIdentity: first.identity, toLocalDate: "2027-01-02" },
    }).conflicts.some((c) => c.code === "target_date_in_past"),
  );
});
test("protected rest and fixed cycle window block invalid placement", () => {
  const onRest = invoke({ protectedDates: ["2027-01-06"] });
  assert.ok(onRest.conflicts.some((c) => c.code === "protected_rest"));
  const overflow = invoke({
    command: { kind: "move", contributionIdentity: first.identity, toLocalDate: "2027-01-11" },
  });
  assert.ok(overflow.conflicts.some((c) => c.code === "outside_cycle_instance"));
});
test("explicit downstream dependencies are diagnosed, never auto-shifted", () => {
  const p = projection();
  p.prescriptionContributions[1].dependencies = [
    {
      beforeContributionIdentity: first.identity,
      minSeparationDays: 5,
    },
  ];
  const r = invoke({ projection: p });
  assert.equal(r.ready, false);
  assert.ok(
    r.conflicts.some((c) => c.code === "dependent_contribution_requires_separate_proposal"),
  );
  assert.deepEqual(
    r.changes.map((x) => x.identity),
    [first.identity],
  );
});
test("composition host changes require a separate host validation", () => {
  const r = invoke({ hostBindings: [{ contributionIdentity: first.identity, host: "gym" }] });
  assert.ok(r.conflicts.some((c) => c.code === "host_revalidation_required"));
});
test("unsupported scope and malformed commands fail closed", () => {
  assert.throws(
    () => invoke({ command: { kind: "insert", contributionIdentity: first.identity } }),
    /Invalid V2 revision command/,
  );
  assert.throws(
    () =>
      invoke({
        command: {
          kind: "move",
          contributionIdentity: first.identity,
          toLocalDate: "2027-01-06",
          scope: "track",
        },
      }),
    /Only explicitly attributed/,
  );
  assert.throws(
    () =>
      invoke({
        command: { kind: "postpone", contributionIdentity: first.identity, postponeDays: 0 },
      }),
    /Postpone requires/,
  );
});
test("skip is explicit and cannot erase draft or completed work", () => {
  const r = invoke({
    command: { kind: "skip", contributionIdentity: first.identity },
    evidence: [{ identity: first.identity, state: "planned" }],
  });
  assert.equal(r.ready, true);
  assert.equal(r.changes[0].after.state, "skipped");
  const notPublished = invoke({
    command: { kind: "skip", contributionIdentity: first.identity },
    evidence: [{ identity: first.identity, state: "draft" }],
  });
  assert.equal(notPublished.ready, false);
  assert.ok(notPublished.conflicts.some((c) => c.code === "skip_requires_planned"));
});
test("unverified capacity, orphaned attribution or warnings block change", () => {
  const p = projection();
  p.unknown = [{ code: "unbound_relative_day_prescription" }];
  assert.ok(
    invoke({ projection: p }).conflicts.some((c) => c.code === "baseline_projection_unverified"),
  );
  p.unknown = [];
  p.conflicts = [{ code: "protected_rest" }];
  assert.ok(
    invoke({ projection: p }).conflicts.some((c) => c.code === "baseline_projection_conflicts"),
  );
});

test("moving onto independent Saturday requires host review, not auto-composition", () => {
  const r = invoke({
    command: { kind: "move", contributionIdentity: first.identity, toLocalDate: "2027-01-09" },
  });
  assert.equal(r.ready, false);
  assert.ok(
    r.conflicts.some(
      (c) =>
        c.code === "co_dated_contributions_require_composition_review" &&
        c.otherContributionIdentity === saturday.identity,
    ),
  );
  assert.deepEqual(
    r.changes.map((c) => c.identity),
    [first.identity],
  );
});
test("skipping a predecessor explicitly blocks unresolved dependent contributions", () => {
  const p = projection();
  p.prescriptionContributions[1].dependencies = [
    {
      beforeContributionIdentity: first.identity,
      minSeparationDays: 3,
    },
  ];
  const r = invoke({
    projection: p,
    command: {
      kind: "skip",
      contributionIdentity: first.identity,
    },
  });
  assert.equal(r.ready, false);
  assert.ok(
    r.conflicts.some(
      (c) =>
        c.code === "dependent_requires_resolution_on_skip" &&
        c.dependentIdentity === saturday.identity,
    ),
  );
});
