/* oxlint-disable import/no-commonjs */
const { validateModelGraph, serialize } = require("./program-model-v2-domain.cjs");

// Read-only structural preview. This never edits a cycle definition, instance,
// track, scheduled session, or past result. #127 owns the versioned commit.
const assessBoundaryChange = ({
  model,
  instanceKey,
  proposedDurationDays,
  protectedInstances = [],
}) => {
  validateModelGraph(model);
  if (!Number.isSafeInteger(proposedDurationDays) || proposedDurationDays < 1) {
    throw new Error("proposedDurationDays must be a positive integer");
  }
  if (!Array.isArray(protectedInstances)) throw new Error("protectedInstances must be an array");
  const byInstance = new Map((model.instances ?? []).map((i) => [i.key, i]));
  const byCycle = new Map((model.cycles ?? []).map((c) => [c.key, c]));
  const instance = byInstance.get(instanceKey);
  if (!instance) throw new Error("Unknown cycle instance: " + instanceKey);
  const cycle = byCycle.get(instance.cycleKey);
  const before = {
    instanceKey,
    cycleKey: cycle.key,
    startRelativeDay: instance.startRelativeDay,
    endRelativeDayExclusive: instance.endRelativeDayExclusive,
    durationDays: cycle.durationDays,
  };
  const after = {
    ...before,
    endRelativeDayExclusive: instance.startRelativeDay + proposedDurationDays,
    durationDays: proposedDurationDays,
  };
  const conflicts = [];
  const warnings = [];
  const affected = [];
  const change = proposedDurationDays !== cycle.durationDays;
  const policy = cycle.boundaryPolicy ?? "fixed";
  const fail = (code, detail = {}) =>
    conflicts.push({
      code,
      severity: "hard",
      instanceKey,
      cycleKey: cycle.key,
      ...detail,
    });
  if (change && policy === "fixed") {
    fail("fixed_boundary", { message: "Fixed boundary requires a separate structural revision." });
  }
  const options = cycle.boundaryOptions ?? {};
  if (
    policy === "bounded_elastic" &&
    (proposedDurationDays < options.minDurationDays ||
      proposedDurationDays > options.maxDurationDays)
  ) {
    fail("outside_elastic_bounds", {
      minDurationDays: options.minDurationDays,
      maxDurationDays: options.maxDurationDays,
      proposedDurationDays,
    });
  }
  if (change && protectedInstances.includes(instanceKey)) {
    fail("protected_instance", {
      message: "The cycle instance contains protected historical evidence.",
    });
  }
  if (change) {
    for (const day of model.relativeDays ?? []) {
      if (day.cycleKey === cycle.key && day.dayIndex > proposedDurationDays) {
        fail("relative_day_outside_boundary", { dayIndex: day.dayIndex });
      }
    }
    for (const track of model.tracks ?? []) {
      if (track.scopeCycleKey === cycle.key && track.temporalBasis === "cycle_relative") {
        for (const dayIndex of track.recurrence.dayIndices) {
          if (dayIndex > proposedDurationDays) {
            fail("track_occurrence_outside_boundary", { trackKey: track.key, dayIndex });
          }
        }
      }
    }
    for (const child of model.instances ?? []) {
      if (
        child.parentKey === instanceKey &&
        child.endRelativeDayExclusive > after.endRelativeDayExclusive
      ) {
        fail("child_outside_parent_boundary", {
          dependentInstanceKey: child.key,
          childEndRelativeDayExclusive: child.endRelativeDayExclusive,
        });
      }
    }
    const siblings = (model.instances ?? []).filter(
      (i) => i.key !== instanceKey && i.parentKey === instance.parentKey,
    );
    for (const sibling of siblings) {
      if (
        instance.startRelativeDay < sibling.endRelativeDayExclusive &&
        after.endRelativeDayExclusive > sibling.startRelativeDay
      ) {
        // Existing overlap is invalid and rejected by validation; only report
        // overlap introduced by the proposed extension.
        if (
          after.endRelativeDayExclusive > instance.endRelativeDayExclusive &&
          sibling.startRelativeDay >= instance.endRelativeDayExclusive
        ) {
          fail("sibling_boundary_overlap", {
            dependentInstanceKey: sibling.key,
            siblingStartRelativeDay: sibling.startRelativeDay,
          });
        }
      }
    }
    if (instance.parentKey) {
      const parent = byInstance.get(instance.parentKey);
      if (after.endRelativeDayExclusive > parent.endRelativeDayExclusive) {
        fail("parent_boundary_exceeded", {
          parentInstanceKey: parent.key,
          parentEndRelativeDayExclusive: parent.endRelativeDayExclusive,
          message: "Parent extension requires a separate, explicitly approved boundary proposal.",
        });
      }
    }
    const reused = (model.instances ?? []).filter(
      (i) => i.cycleKey === cycle.key && i.key !== instanceKey,
    );
    if (reused.length) {
      warnings.push({
        code: "shared_definition_revision_required",
        instanceKey,
        otherInstanceKeys: reused.map((i) => i.key).sort(),
        message: "Do not mutate a shared cycle definition in place; #127 must version the change.",
      });
    }
    affected.push({
      kind: "cycle_instance",
      instanceKey,
      beforeEndRelativeDayExclusive: before.endRelativeDayExclusive,
      proposedEndRelativeDayExclusive: after.endRelativeDayExclusive,
    });
  }
  conflicts.sort((a, b) => serialize(a).localeCompare(serialize(b)));
  const canPropose = conflicts.length === 0;
  const result = {
    type: "boundary_change_preview",
    instanceKey,
    cycleKey: cycle.key,
    boundaryPolicy: policy,
    before,
    after,
    changed: change,
    canPropose,
    requiresApproval: change,
    requiresDefinitionRevision: change,
    affected,
    warnings,
    conflicts,
  };
  return { ...result, fingerprintInput: serialize(result) };
};
module.exports = { assessBoundaryChange };
