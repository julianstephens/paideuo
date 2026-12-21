/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { publicationPreflight } = require("./program-model-v2-publication-preflight.cjs");
const anchor = {
  startLocalDate: "2027-01-01",
  endLocalDate: "2027-01-09",
  timezone: "America/New_York",
};
const contributions = [
  {
    identity: "climb:limit:1",
    trackKey: "climb",
    sourceRuleKey: "limit",
    recurrenceOrdinal: 1,
    plannedLocalDate: "2027-01-05",
    prescriptionVersion: 3,
    prescriptionSnapshot: { title: "Limit" },
  },
  {
    identity: "sat:mobility:1",
    trackKey: "sat",
    sourceRuleKey: "mobility",
    recurrenceOrdinal: 1,
    plannedLocalDate: "2027-01-05",
    prescriptionVersion: 2,
    prescriptionSnapshot: { title: "Mobility" },
  },
];
const projection = () => ({
  prescriptionContributions: structuredClone(contributions),
  conflicts: [],
  unknown: [],
});
const composition = () => ({
  revision: 3,
  status: "configured",
  ready: true,
  conflicts: [],
  unknown: [],
  workouts: [
    {
      hostIdentity: "climb:limit:1",
      plannedLocalDate: "2027-01-05",
      windowKey: "wed",
      members: [
        {
          contributionIdentity: "climb:limit:1",
          order: 0,
          required: true,
          durationMinutes: 80,
          equipment: ["wall"],
        },
        {
          contributionIdentity: "sat:mobility:1",
          order: 1,
          required: false,
          durationMinutes: 20,
          equipment: [],
        },
      ],
    },
  ],
});
const run = (options = {}) =>
  publicationPreflight({
    composition: composition(),
    projection: projection(),
    anchor,
    programStatus: "draft",
    ...options,
  });
test("creates deterministic logical execution candidates without fabricating IDs", () => {
  const r = run(),
    repeat = run();
  assert.deepEqual(r, repeat);
  assert.equal(r.ready, true);
  assert.equal(r.commitEnabled, false);
  assert.equal(r.candidates[0].logicalKey, "v2-host:climb:limit:1");
  assert.equal(r.candidates[0].timezone, "America/New_York");
  assert.equal(r.candidates[0].members[1].prescriptionVersion, 2);
  assert.deepEqual(r.candidates[0].members[1].prescriptionSnapshot, { title: "Mobility" });
  assert.ok(!Object.hasOwn(r.candidates[0], "executionId"));
  assert.equal(r.candidates.length, 1);
});
test("existing calendar schedules and compositions block a second publication path", () => {
  assert.ok(
    run({ existingSchedule: true }).conflicts.some(
      (x) => x.code === "existing_calendar_schedule_requires_cutover",
    ),
  );
  assert.ok(
    run({ existingCompositions: [{ id: "existing" }] }).conflicts.some(
      (x) => x.code === "existing_v2_compositions_require_reconciliation",
    ),
  );
  assert.equal(run({ existingSchedule: true }).ready, false);
});
test("unknown composition and projection evidence fail closed", () => {
  const c = composition();
  c.unknown = [{ code: "capacity_unverified" }];
  const p = projection();
  p.unknown = [{ code: "unattributed_recurrence" }];
  const r = run({ composition: c, projection: p });
  assert.equal(r.ready, false);
  assert.ok(r.unknown.some((x) => x.code === "composition_has_unknowns"));
  assert.ok(r.unknown.some((x) => x.code === "projection_has_unknowns"));
});
test("every source contribution must be composed exactly once", () => {
  const c = composition();
  c.workouts[0].members.pop();
  assert.ok(run({ composition: c }).unknown.some((x) => x.code === "source_not_composed"));
  c.workouts[0].members.push({ ...c.workouts[0].members[0] });
  assert.throws(() => run({ composition: c }), /multiply composed/);
});
test("persisted draft dates cannot be replaced with authored source dates", () => {
  const p = projection();
  p.prescriptionContributions[0].persistedPlannedLocalDate = "2027-01-06";
  assert.ok(
    run({ projection: p }).conflicts.some(
      (x) => x.code === "host_date_differs_from_persisted_draft",
    ),
  );
});
test("unanchored and non-editable programs cannot pass publication preflight", () => {
  const r = run({ anchor: null, programStatus: "completed" });
  assert.equal(r.ready, false);
  assert.ok(r.conflicts.some((x) => x.code === "authoritative_anchor_required"));
  assert.ok(r.conflicts.some((x) => x.code === "program_not_editable"));
});

test("existing V2 execution staging refuses duplicate materialization", () => {
  const staged = run({ existingExecutionStaging: [{ id: "existing-stage" }] });
  assert.equal(staged.ready, false);
  assert.ok(
    staged.conflicts.some((c) => c.code === "existing_execution_staging_requires_reconciliation"),
  );
  assert.equal(staged.commitEnabled, false);
});

test("published immutable V2 execution evidence blocks a second publication", () => {
  const result = run({ existingPublishedExecutions: [{ id: "published-snapshot" }] });
  assert.equal(result.ready, false);
  assert.equal(result.commitEnabled, false);
  assert.ok(result.conflicts.some((x) => x.code === "already_published"));
});

test("legacy execution claims independently block ordinary publication", () => {
  const result = run({ existingLegacyIdentityClaims: [{ id: "legacy" }] });
  assert.equal(result.ready, false);
  assert.equal(result.commitEnabled, false);
  assert.ok(
    result.conflicts.some((x) => x.code === "legacy_identity_claims_require_reconciliation"),
  );
});
