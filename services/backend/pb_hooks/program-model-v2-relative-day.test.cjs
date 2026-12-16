/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validateRelativeDayBindings,
  reconcileRelativeDays,
} = require("./program-model-v2-relative-day.cjs");
const model = () => ({
  cycles: [{ key: "micro", kind: "micro", durationDays: 9 }],
  instances: [
    {
      key: "micro:1",
      cycleKey: "micro",
      ordinal: 1,
      startRelativeDay: 1,
      endRelativeDayExclusive: 10,
    },
    {
      key: "micro:2",
      cycleKey: "micro",
      ordinal: 2,
      startRelativeDay: 10,
      endRelativeDayExclusive: 19,
    },
  ],
  relativeDays: [
    {
      cycleKey: "micro",
      dayIndex: 6,
      kind: "training",
      prescriptions: [
        { key: "limit", type: "workout", binding: { trackKey: "primary", ruleKey: "limit" } },
        { key: "strength", type: "workout", binding: { trackKey: "primary", ruleKey: "strength" } },
      ],
    },
  ],
  tracks: [
    {
      key: "primary",
      temporalBasis: "cycle_relative",
      scopeCycleKey: "micro",
      recurrence: { kind: "each_cycle_instance", dayIndices: [6] },
      prescriptionRules: [
        { key: "limit", version: 1, when: { dayIndex: 6 }, snapshot: { title: "Limit" } },
        { key: "strength", version: 1, when: { dayIndex: 6 }, snapshot: { title: "Strength" } },
      ],
    },
  ],
});
const contribution = (instance, rule, ordinal, localDate) => ({
  identity: "primary:" + rule + ":" + ordinal,
  trackKey: "primary",
  sourceRuleKey: rule,
  cycleInstanceKey: instance,
  relativeDayIndex: 6,
  originalLocalDate: localDate,
  prescriptionVersion: 1,
});
const contributions = () => [
  contribution("micro:1", "limit", 1, "2027-01-06"),
  contribution("micro:1", "strength", 1, "2027-01-06"),
  contribution("micro:2", "limit", 2, "2027-01-15"),
  contribution("micro:2", "strength", 2, "2027-01-15"),
];
const run = (
  m = model(),
  list = contributions(),
  range = { start: "2027-01-01", end: "2027-01-18" },
) =>
  reconcileRelativeDays({
    model: m,
    contributions: list,
    range,
    programStartLocalDate: "2027-01-01",
  });
test("two independent workouts bind to two explicit rules across nine-day instances", () => {
  const result = run();
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(
    result.bindings.map((b) => b.contributionIdentity),
    ["primary:limit:1", "primary:strength:1", "primary:limit:2", "primary:strength:2"],
  );
});
test("unbound historical V2 drafts survive validation but cannot publish silently", () => {
  const m = model();
  delete m.relativeDays[0].prescriptions[0].binding;
  assert.equal(validateRelativeDayBindings(m), true);
  const result = run(m);
  assert.equal(
    result.conflicts.filter((c) => c.code === "unbound_relative_day_prescription").length,
    2,
  );
  assert.equal(result.bindings.length, 2);
});
test("binding requires a real in-scope cycle-relative track and same-day rule", () => {
  const m = model();
  m.relativeDays[0].prescriptions[0].binding.trackKey = "missing";
  assert.throws(() => validateRelativeDayBindings(m), /cycle-relative track scoped/);
  m.relativeDays[0].prescriptions[0].binding.trackKey = "primary";
  m.relativeDays[0].prescriptions[0].binding.ruleKey = "unknown";
  assert.throws(() => validateRelativeDayBindings(m), /rule selecting that exact cycle day/);
});
test("duplicate claims and malformed binding objects fail graph validation", () => {
  const m = model();
  m.relativeDays[0].prescriptions[1].binding.ruleKey = "limit";
  assert.throws(() => validateRelativeDayBindings(m), /cannot claim the same/);
  m.relativeDays[0].prescriptions[1].binding = {
    trackKey: "primary",
    ruleKey: "strength",
    overridePublished: true,
  };
  assert.throws(() => validateRelativeDayBindings(m), /typed track\/rule binding/);
});
test("missing and date-mismatched contributions produce hard explainable conflicts", () => {
  const missing = run(
    model(),
    contributions().filter((c) => c.identity !== "primary:strength:1"),
  );
  assert.ok(missing.conflicts.some((c) => c.code === "missing_bound_contribution"));
  const wrong = contributions();
  wrong[0].originalLocalDate = "2027-01-07";
  assert.ok(
    run(model(), wrong).conflicts.some((c) => c.code === "relative_day_source_date_mismatch"),
  );
});
test("partial projection horizon checks only visible day instances", () => {
  const result = run(model(), contributions().slice(0, 2), {
    start: "2027-01-01",
    end: "2027-01-09",
  });
  assert.equal(result.bindings.length, 2);
  assert.deepEqual(result.conflicts, []);
});
test("rest and recovery prescriptions are not silently converted into workout contributions", () => {
  const m = model();
  m.relativeDays[0].prescriptions.push({ key: "mobility", type: "recovery" });
  assert.equal(run(m).bindings.length, 4);
  m.relativeDays[0].prescriptions[2].binding = { trackKey: "primary", ruleKey: "limit" };
  assert.throws(() => validateRelativeDayBindings(m), /Only workout prescriptions/);
});
