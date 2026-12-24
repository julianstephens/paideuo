import test from "node:test";
import assert from "node:assert/strict";
import {
  parseWorkspace,
  verifiedReceipt,
  validateGoal,
  validateSeason,
  goalTargetText,
  fieldUnit,
  resolveGoal,
  ref,
  scopeEditable,
  setGoalBinding,
  goalBindings,
} from "./seasonModel.ts";
const digest = "a".repeat(64);
const goal = {
  title: "V7 benchmark",
  category: "climbing",
  status: "planned",
  targetDate: "2027-11-06",
  target: { kind: "milestone", description: "Three V7 sends" },
  evidenceReferences: [],
  context: "Use the benchmark gym",
};
const version = {
  kind: "trainingGoal",
  key: "goal-1",
  version: 1,
  contentHash: digest,
  operationId: "save-1",
  payload: goal,
};
const latest = {
  ...version,
  version: 2,
  contentHash: "b".repeat(64),
  operationId: "save-2",
  payload: { ...goal, title: "V8 benchmark" },
};
const chain = { key: version.key, latest, versions: [version, latest] };
const entry = {
  title: "Performance season",
  kind: "intention",
  status: "tentative",
  startLocalDate: "2027-09-01",
  endLocalDate: "2027-11-30",
  goalReferences: [ref(version)],
};
const model = {
  modelVersion: 2,
  programKey: "program",
  timezone: "UTC",
  cycles: [
    { key: "phase", kind: "meso" },
    { key: "micro", kind: "micro", parentKey: "phase" },
    { key: "future", kind: "meso" },
  ],
  instances: [
    { cycleKey: "phase", startRelativeDay: 1 },
    { cycleKey: "micro", startRelativeDay: 1 },
    { cycleKey: "micro", startRelativeDay: 10 },
    { cycleKey: "future", startRelativeDay: 19 },
  ],
  planning: { placements: [{ retained: true }], goalBindings: [] },
};
test("training goals support milestones and finite numeric targets with exact metric evidence", () => {
  assert.equal(validateGoal(goal), undefined);
  assert.equal(validateGoal({ ...goal, targetDate: "2027-02-29" }), "Enter a valid target date.");
  assert.equal(
    validateGoal({ ...goal, evidenceReferences: ["abc123def456ghi"] }) !== undefined,
    true,
  );
  const numeric = {
    ...goal,
    metricDefinitionId: "abc123def456ghi",
    target: { kind: "numeric", comparison: "at_least", value: 42, unit: "kg", fieldKey: "load" },
    evidenceReferences: ["a12345678912345"],
  };
  assert.equal(validateGoal(numeric), undefined);
  assert.equal(goalTargetText(numeric), "≥ 42 kg");
  assert.ok(validateGoal({ ...numeric, target: { ...numeric.target, value: NaN } }));
  assert.ok(validateGoal({ ...numeric, metricDefinitionId: undefined }));
  assert.equal(fieldUnit({ type: "duration" }), "seconds");
  assert.equal(fieldUnit({ type: "number" }), "unitless");
});
test("season intentions are independent dates and pin exactly one version per goal", () => {
  assert.equal(validateSeason(entry), undefined);
  assert.ok(validateSeason({ ...entry, endLocalDate: "2027-08-31" }));
  assert.ok(validateSeason({ ...entry, goalReferences: [ref(version), ref(latest)] }));
  assert.deepEqual(resolveGoal([chain], entry.goalReferences[0]), version);
  assert.equal(resolveGoal([chain], { ...ref(version), contentHash: "c".repeat(64) }), undefined);
});
test("planning responses require contiguous version chains and identity-matched save receipts", () => {
  assert.deepEqual(parseWorkspace({ trainingGoal: [chain], seasonPlanEntry: [] }).trainingGoal, [
    chain,
  ]);
  assert.throws(() =>
    parseWorkspace({ trainingGoal: [{ ...chain, versions: [latest] }], seasonPlanEntry: [] }),
  );
  const request = {
    kind: "trainingGoal",
    key: version.key,
    expectedVersion: 1,
    operationId: latest.operationId,
    payload: latest.payload,
  };
  assert.deepEqual(verifiedReceipt(request, latest), latest);
  assert.throws(() => verifiedReceipt({ ...request, expectedVersion: 0 }, latest));
  assert.throws(() => verifiedReceipt(request, { ...latest, operationId: "other" }));
  assert.throws(() => verifiedReceipt(request, { ...latest, payload: goal }));
});
test("goal bindings preserve other planning fields and require explicit updates", () => {
  const basis = {
    published: false,
    startLocalDate: "2027-01-01",
    effectiveLocalDate: "2027-01-01",
  };
  const first = setGoalBinding(model, basis, undefined, version.key, version);
  const scoped = setGoalBinding(first, basis, "phase", version.key, version);
  assert.deepEqual(goalBindings(scoped), [
    { goal: ref(version) },
    { goal: ref(version), cycleKey: "phase" },
  ]);
  const newer = setGoalBinding(scoped, basis, "phase", latest.key, latest);
  assert.deepEqual(goalBindings(newer), [
    { goal: ref(version) },
    { goal: ref(latest), cycleKey: "phase" },
  ]);
  assert.deepEqual(newer.planning.placements, model.planning.placements);
  assert.deepEqual(goalBindings(setGoalBinding(newer, basis, "phase", latest.key)), [
    { goal: ref(version) },
  ]);
  assert.deepEqual(model.planning.goalBindings, []);
  assert.throws(() =>
    setGoalBinding(model, basis, "phase", latest.key, {
      ...latest,
      payload: { ...latest.payload, status: "archived" },
    }),
  );
});
test("protected published scopes cannot be rebound; future scopes remain available", () => {
  const basis = { published: true, startLocalDate: "2027-01-01", effectiveLocalDate: "2027-01-10" };
  assert.equal(scopeEditable(model, basis), false);
  assert.equal(scopeEditable(model, basis, "micro"), false);
  assert.equal(scopeEditable(model, basis, "future"), true);
  assert.equal(scopeEditable(model, basis, "missing"), false);
  assert.throws(() => setGoalBinding(model, basis, undefined, version.key, version));
  assert.equal(
    goalBindings(setGoalBinding(model, basis, "future", version.key, version)).length,
    1,
  );
});
