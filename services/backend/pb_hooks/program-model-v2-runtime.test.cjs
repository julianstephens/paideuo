/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { scope, validateRuntimeEvidence } = require("./program-model-v2-runtime.cjs");
test("runtime is explicit, exact-owner and V2-only", () => {
  const env = { program: "p", owner: "u" };
  assert.equal(scope("p", "u", env, 0), true);
  for (const [p, u, e, n] of [
    ["p", "u", {}, 0],
    ["p", "v", env, 0],
    ["other", "u", env, 0],
    ["p", "u", env, 1],
  ])
    assert.equal(scope(p, u, e, n), false);
});
test("real member evidence retains attribution and rejects synthetic, duplicate or foreign results", () => {
  const member = {
    componentKey: "member",
    contributionIdentity: "source",
    prescriptionSnapshot: { components: [{ key: "lift" }] },
  };
  const snapshot = { members: [member] };
  const result = {
    kind: "v2_workout_member_result",
    components: [
      {
        componentKey: "lift",
        status: "completed",
        actual: {
          componentKey: "lift",
          sets: 1,
          strengthSets: [{ setNumber: 1, load: { value: 15, unit: "lb" }, reps: "5", rpe: 7 }],
        },
      },
    ],
    completion: {
      completedDate: "2027-01-06",
      notes: "",
      sessionRpe: 7,
      aerobicMeasurements: [],
      timing: {
        startedAt: Date.parse("2027-01-06T12:00:00Z"),
        stoppedAt: Date.parse("2027-01-06T12:01:00Z"),
        activeDurationMs: 60000,
        sections: [],
      },
    },
  };
  const component = { componentKey: "member", contributionIdentity: "source", result };
  const attempt = {
    attemptId: "attempt",
    operationId: "complete:attempt",
    finishedAt: "2027-01-06T12:01:00Z",
    elapsedMs: 60000,
    componentResults: [component],
  };
  assert.equal(validateRuntimeEvidence(attempt, snapshot), true);
  for (const bad of [
    { ...attempt, componentResults: [{ ...component, result: { rehearsal: true } }] },
    { ...attempt, componentResults: [component, component] },
    { ...attempt, componentResults: [{ ...component, contributionIdentity: "wrong" }] },
    {
      ...attempt,
      componentResults: [
        {
          ...component,
          result: { ...result, components: [{ ...result.components[0], componentKey: "foreign" }] },
        },
      ],
    },
    {
      ...attempt,
      componentResults: [
        {
          ...component,
          result: {
            ...result,
            completion: {
              ...result.completion,
              timing: { ...result.completion.timing, activeDurationMs: 1 },
            },
          },
        },
      ],
    },
  ])
    assert.equal(validateRuntimeEvidence(bad, snapshot), false);
});

test("explicit component lifecycle is distinct from legacy status and measured actuals", () => {
  const member = {
    componentKey: "member",
    contributionIdentity: "source",
    prescriptionSnapshot: { components: [{ key: "lift" }, { key: "optional", optional: true }] },
  };
  const snapshot = { members: [member] };
  const resolvedAt = Date.parse("2027-01-06T12:02:00Z");
  const lift = {
    componentKey: "lift",
    status: "completed",
    execution: { status: "modified", resolvedAt, reason: "Reduced load" },
    actual: { componentKey: "lift", sets: 1 },
  };
  const optional = {
    componentKey: "optional",
    status: "skipped",
    execution: { status: "unresolved", resolvedAt: null },
    actual: { componentKey: "optional", durationMin: 1 },
  };
  const attempt = (components) => ({
    attemptId: "attempt",
    operationId: "complete:attempt",
    finishedAt: "2027-01-06T12:01:00Z",
    elapsedMs: 60000,
    componentResults: [
      {
        componentKey: member.componentKey,
        contributionIdentity: member.contributionIdentity,
        result: {
          kind: "v2_workout_member_result",
          components,
          completion: {
            completedDate: "2027-01-06",
            notes: "",
            aerobicMeasurements: [],
            timing: {
              startedAt: Date.parse("2027-01-06T12:00:00Z"),
              stoppedAt: Date.parse("2027-01-06T12:01:00Z"),
              activeDurationMs: 60000,
              sections: [],
            },
          },
        },
      },
    ],
  });
  const validate = (...components) => validateRuntimeEvidence(attempt(components), snapshot);
  assert.equal(validate(lift, optional), true);
  assert.equal(
    validate(
      { ...lift, actual: null, execution: { status: "completed_as_prescribed", resolvedAt } },
      { ...optional, execution: { status: "skipped", resolvedAt } },
    ),
    true,
  );
  const { execution: _lift, ...legacyLift } = lift;
  const { execution: _optional, ...legacyOptional } = optional;
  assert.equal(validate(legacyLift, legacyOptional), true);
  assert.equal(validate(lift, legacyOptional), false);
  for (const execution of [
    null,
    { status: "unknown", resolvedAt },
    { status: "modified" },
    { status: "modified", resolvedAt: null },
    { status: "modified", resolvedAt: -1 },
    { status: "modified", resolvedAt: 1.5 },
    { status: "modified", resolvedAt, reason: " " },
    { status: "modified", resolvedAt, reason: "x".repeat(10001) },
    { status: "modified", resolvedAt, unknown: true },
    { status: "completed_as_prescribed", resolvedAt, reason: "not permitted" },
    { status: "skipped", resolvedAt }, // incompatible with the legacy status
  ])
    assert.equal(validate({ ...lift, execution }, optional), false);
  assert.equal(
    validate(lift, { ...optional, execution: { status: "unresolved", resolvedAt } }),
    false,
  );
  assert.equal(validate(lift, { ...optional, componentKey: "lift" }), false);
  assert.equal(validate(lift), false);
});
