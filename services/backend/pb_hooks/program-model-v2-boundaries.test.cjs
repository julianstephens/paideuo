/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { assessBoundaryChange } = require("./program-model-v2-boundaries.cjs");

const base = (policy = "elastic") => ({
  modelVersion: 2,
  programKey: "winter",
  cycles: [
    { key: "macro", kind: "macro", durationDays: 30 },
    { key: "meso", kind: "meso", parentKey: "macro", durationDays: 18 },
    {
      key: "micro",
      kind: "micro",
      parentKey: "meso",
      durationDays: 9,
      boundaryPolicy: policy,
      ...(policy === "bounded_elastic"
        ? { boundaryOptions: { minDurationDays: 7, maxDurationDays: 11 } }
        : {}),
    },
  ],
  instances: [
    {
      key: "macro1",
      cycleKey: "macro",
      ordinal: 1,
      startRelativeDay: 1,
      endRelativeDayExclusive: 31,
    },
    {
      key: "meso1",
      cycleKey: "meso",
      ordinal: 1,
      parentKey: "macro1",
      startRelativeDay: 1,
      endRelativeDayExclusive: 19,
    },
    {
      key: "micro1",
      cycleKey: "micro",
      ordinal: 1,
      parentKey: "meso1",
      startRelativeDay: 1,
      endRelativeDayExclusive: 10,
    },
    {
      key: "micro2",
      cycleKey: "micro",
      ordinal: 2,
      parentKey: "meso1",
      startRelativeDay: 10,
      endRelativeDayExclusive: 19,
    },
  ],
  tracks: [
    {
      key: "climb",
      scopeCycleKey: "micro",
      temporalBasis: "cycle_relative",
      recurrence: { kind: "each_cycle_instance", dayIndices: [1, 4, 7] },
    },
  ],
});
const change = (model, days, extras = {}) =>
  assessBoundaryChange({
    model,
    instanceKey: "micro1",
    proposedDurationDays: days,
    ...extras,
  });

test("unchanged fixed boundary is a no-op; changing it is blocked", () => {
  const model = base("fixed");
  const original = JSON.stringify(model);
  const same = change(model, 9);
  assert.equal(same.changed, false);
  assert.equal(same.canPropose, true);
  const altered = change(model, 8);
  assert.equal(altered.canPropose, false);
  assert.ok(altered.conflicts.some((c) => c.code === "fixed_boundary"));
  assert.equal(JSON.stringify(model), original);
});
test("elastic shortening proposes an explicit structural revision without mutating instances", () => {
  const model = base();
  const result = change(model, 8);
  assert.equal(result.canPropose, true);
  assert.equal(result.after.endRelativeDayExclusive, 9);
  assert.equal(result.requiresApproval, true);
  assert.equal(result.requiresDefinitionRevision, true);
  assert.equal(model.instances[2].endRelativeDayExclusive, 10);
  assert.ok(result.warnings.some((x) => x.code === "shared_definition_revision_required"));
  assert.deepEqual(result, change(model, 8));
});
test("bounded elasticity enforces minimum and maximum inclusive", () => {
  const model = base("bounded_elastic");
  assert.equal(change(model, 7).canPropose, true);
  assert.equal(change(model, 6).conflicts[0].code, "outside_elastic_bounds");
  assert.equal(change(model, 12).conflicts[0].code, "outside_elastic_bounds");
});
test("extension cannot silently overlap the next sibling", () => {
  const result = change(base(), 10);
  assert.ok(result.conflicts.some((c) => c.code === "sibling_boundary_overlap"));
});
test("parent overflow is an explicit conflict, not cascading parent mutation", () => {
  const model = base();
  model.instances = model.instances.filter((x) => x.key !== "micro2");
  model.instances[2].startRelativeDay = 10;
  model.instances[2].endRelativeDayExclusive = 19;
  const result = change(model, 10);
  assert.ok(result.conflicts.some((c) => c.code === "parent_boundary_exceeded"));
  assert.equal(model.instances[1].endRelativeDayExclusive, 19);
});
test("truncating protected relative days or track recurrence reports conflicts", () => {
  const model = base();
  model.relativeDays = [{ cycleKey: "micro", dayIndex: 9, kind: "rest", protectedRest: true }];
  const result = change(model, 6);
  assert.ok(result.conflicts.some((c) => c.code === "relative_day_outside_boundary"));
  assert.ok(
    result.conflicts.some(
      (c) => c.code === "track_occurrence_outside_boundary" && c.dayIndex === 7,
    ),
  );
});
test("published or completed historical cycle instances cannot change", () => {
  const result = change(base(), 8, { protectedInstances: ["micro1"] });
  assert.ok(result.conflicts.some((c) => c.code === "protected_instance"));
});
test("child containment must survive a parent boundary change", () => {
  const model = base();
  model.cycles[1].boundaryPolicy = "elastic";
  const result = assessBoundaryChange({
    model,
    instanceKey: "meso1",
    proposedDurationDays: 16,
  });
  assert.ok(result.conflicts.some((c) => c.code === "child_outside_parent_boundary"));
});
test("invalid duration and unknown instance are rejected", () => {
  assert.throws(() => change(base(), 0), /positive integer/);
  assert.throws(
    () =>
      assessBoundaryChange({
        model: base(),
        instanceKey: "unknown",
        proposedDurationDays: 8,
      }),
    /Unknown cycle instance/,
  );
});
