/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validatePrescriptionRules,
  attributeOccurrences,
} = require("./program-model-v2-attribution.cjs");
const track = () => ({
  key: "climb",
  temporalBasis: "cycle_relative",
  recurrence: { kind: "each_cycle_instance", dayIndices: [1, 4, 7] },
  prescriptionRules: [
    { key: "limit", version: 2, when: { dayIndex: 1 }, snapshot: { title: "Limit" } },
    { key: "volume", version: 1, when: { dayIndex: 7 }, snapshot: { title: "Volume" } },
  ],
});
const occurrence = (day, ordinal = 1) => ({
  identity: "climb:micro:" + ordinal + ":day:" + day + ":" + ordinal,
  trackKey: "climb",
  temporalBasis: "cycle_relative",
  originalLocalDate: "2027-01-0" + day,
  plannedLocalDate: "2027-01-0" + day,
  cycleInstanceKey: "micro:" + ordinal,
  relativeDayIndex: day,
  recurrenceOrdinal: ordinal,
});
const run = (model, occurrences) =>
  attributeOccurrences({ model, occurrences, range: { start: "2027-01-01", end: "2027-01-09" } });
test("different rules on distinct relative days preserve source identity and versions", () => {
  const model = { tracks: [track()] };
  const result = run(model, [occurrence(1), occurrence(7)]);
  assert.deepEqual(
    result.contributions.map((c) => [c.identity, c.prescriptionVersion]),
    [
      ["climb:limit:1", 2],
      ["climb:volume:1", 1],
    ],
  );
  assert.deepEqual(result.conflicts, []);
});
test("multiple prescriptions on one day remain distinct contribution identities", () => {
  const t = track();
  t.prescriptionRules.push({
    key: "strength",
    version: 3,
    when: { dayIndex: 1 },
    snapshot: { title: "Strength supplement" },
  });
  const result = run({ tracks: [t] }, [occurrence(1)]);
  assert.deepEqual(
    result.contributions.map((x) => x.identity),
    ["climb:limit:1", "climb:strength:1"],
  );
});
test("stored prescription snapshots are immutable in projection and version drift blocks", () => {
  const saved = {
    trackKey: "climb",
    ruleKey: "limit",
    ordinal: 1,
    cycleInstanceKey: "micro:1",
    relativeDayIndex: 1,
    prescriptionVersion: 1,
    prescriptionSnapshot: { title: "Historical" },
    persistedId: "record123",
  };
  const result = run({ tracks: [track()], contributions: [saved] }, [occurrence(1)]);
  assert.equal(result.contributions[0].prescriptionSnapshot.title, "Historical");
  assert.equal(result.contributions[0].authoredSnapshot.title, "Limit");
  assert.equal(result.contributions[0].persistedContributionId, "record123");
  assert.equal(result.conflicts[0].code, "prescription_revision_requires_review");
});
test("explicit constraints and dependencies are attached only to matching rule", () => {
  const t = track();
  t.constraints = { allowedWeekdays: [1, 2, 3, 4, 5, 6, 7] };
  t.prescriptionRules[0].constraints = { minSeparationDays: 3 };
  t.prescriptionRules[0].dependencies = [
    { beforeContributionIdentity: "climb:volume:1", minSeparationDays: 3 },
  ];
  const result = run({ tracks: [t] }, [occurrence(1), occurrence(7)]);
  assert.equal(result.contributions[0].constraints.minSeparationDays, 3);
  assert.deepEqual(result.contributions[0].dependencies, [
    {
      beforeContributionIdentity: "climb:volume:1",
      minSeparationDays: 3,
    },
  ]);
  assert.deepEqual(result.contributions[1].dependencies, []);
});
test("invalid selectors, rule versions, and unsafe fields fail closed", () => {
  const t = track();
  t.prescriptionRules[0].when = { weekday: 6 };
  assert.throws(() => validatePrescriptionRules(t), /incompatible/);
  t.prescriptionRules[0].when = { dayIndex: 1 };
  t.prescriptionRules[0].version = 0;
  assert.throws(() => validatePrescriptionRules(t), /positive integer/);
  t.prescriptionRules[0].version = 2;
  t.prescriptionRules[0].dependencies = [
    { beforeContributionIdentity: "other:limit:1", minSeparationDays: -1 },
  ];
  assert.throws(() => validatePrescriptionRules(t), /Invalid explicit/);
});
test("undulation by ordinal is deterministic, unmatched recurrence remains unverified", () => {
  const t = track();
  t.prescriptionRules[0].when.ordinals = [2];
  const result = run({ tracks: [t] }, [occurrence(1)]);
  assert.deepEqual(result.contributions, []);
  assert.equal(result.unknown[0].code, "unattributed_recurrence");
});
test("unmatched persisted contribution is visible, never silently dropped", () => {
  const saved = {
    trackKey: "climb",
    ruleKey: "orphan",
    ordinal: 1,
    prescriptionVersion: 1,
    prescriptionSnapshot: { title: "Orphan" },
  };
  const result = run({ tracks: [track()], contributions: [saved] }, []);
  assert.equal(result.unknown[0].code, "unmatched_persisted_contribution");
});

test("dependency rules reject contradictory maximum spacing and invalid recovery hours", () => {
  const t = track();
  t.prescriptionRules[0].dependencies = [
    { beforeContributionIdentity: "climb:volume:1", minSeparationDays: 3, maxSeparationDays: 2 },
  ];
  assert.throws(() => validatePrescriptionRules(t), /Invalid explicit prescription dependency/);
  t.prescriptionRules[0].dependencies = [
    { beforeContributionIdentity: "climb:volume:1", minRecoveryHours: -24 },
  ];
  assert.throws(() => validatePrescriptionRules(t), /Invalid explicit prescription dependency/);
});

test("historical snapshot edits without version increments are surfaced", () => {
  const persisted = {
    trackKey: "climb",
    ruleKey: "limit",
    ordinal: 1,
    cycleInstanceKey: "micro:1",
    relativeDayIndex: 1,
    prescriptionVersion: 2,
    prescriptionSnapshot: { title: "Old title" },
    originalLocalDate: "2027-01-01",
  };
  const result = run({ tracks: [track()], contributions: [persisted] }, [occurrence(1)]);
  assert.ok(result.conflicts.some((c) => c.code === "snapshot_changed_without_version_increment"));
  assert.equal(result.contributions[0].prescriptionSnapshot.title, "Old title");
  assert.equal(result.contributions[0].authoredSnapshot.title, "Limit");
});
test("identical snapshots with different object key order do not cause false conflicts", () => {
  const t = track();
  t.prescriptionRules[0].snapshot = { title: "Limit", details: { reps: 3, load: 5 } };
  const saved = {
    trackKey: "climb",
    ruleKey: "limit",
    ordinal: 1,
    cycleInstanceKey: "micro:1",
    relativeDayIndex: 1,
    prescriptionVersion: 2,
    prescriptionSnapshot: { details: { load: 5, reps: 3 }, title: "Limit" },
  };
  assert.deepEqual(run({ tracks: [t], contributions: [saved] }, [occurrence(1)]).conflicts, []);
});
