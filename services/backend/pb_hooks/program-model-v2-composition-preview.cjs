/* oxlint-disable import/no-commonjs */
const { composeProjectedWorkouts } = require("./program-model-v2-composition.cjs");
const { addCivilDays } = require("./program-model-v2-projection.cjs");
const { resolveDay } = require("./program-model-v2-availability.cjs");

// Assemble a read-only composition from server-owned authored model,
// projected contributions, and versioned binding decisions. A projected
// contribution remains distinct from its future executable session identity.
const protectedRestDates = ({ model, programStartLocalDate, range }) => {
  const dates = new Set();
  for (const day of model.relativeDays ?? []) {
    if (!day.protectedRest) continue;
    for (const instance of model.instances ?? []) {
      if (instance.cycleKey !== day.cycleKey) continue;
      const date = addCivilDays(
        programStartLocalDate,
        instance.startRelativeDay + day.dayIndex - 2,
      );
      if (date >= range.start && date <= range.end) dates.add(date);
    }
  }
  return [...dates].sort();
};
const summarizeWindowUtilization = (workouts, availability) => {
  const groups = new Map();
  for (const w of workouts) {
    if (!w.windowKey) continue;
    const key = w.plannedLocalDate + ":" + w.windowKey;
    const group = groups.get(key) ?? {
      date: w.plannedLocalDate,
      windowKey: w.windowKey,
      hostIdentities: [],
      members: [],
    };
    group.hostIdentities.push(w.hostIdentity);
    group.members.push(...w.members);
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.windowKey.localeCompare(b.windowKey))
    .map((g) => {
      const day = availability ? resolveDay(availability, g.date) : null;
      const window = day?.windows.find((w) => w.key === g.windowKey);
      const durationKnown = g.members.every((m) => m.durationMinutes !== null);
      const demandMinutes = durationKnown
        ? g.members.reduce((sum, m) => sum + m.durationMinutes, 0)
        : null;
      const capacityMinutes = window?.capacityMinutes ?? null;
      return {
        date: g.date,
        windowKey: g.windowKey,
        hostIdentities: g.hostIdentities.sort(),
        demandMinutes,
        capacityMinutes,
        remainingMinutes:
          demandMinutes === null || capacityMinutes === null
            ? null
            : capacityMinutes - demandMinutes,
        status: !availability
          ? "unconfigured"
          : !window
            ? "unavailable"
            : demandMinutes === null || capacityMinutes === null
              ? "unverified"
              : demandMinutes > capacityMinutes
                ? "exceeded"
                : "within_capacity",
      };
    });
};
const previewComposition = ({
  model,
  plan,
  programStartLocalDate,
  availability,
  storedBindings = null,
  revision = null,
}) => {
  if (!plan || !Array.isArray(plan.prescriptionContributions))
    throw Error("A projected prescription plan is required");
  const bindings = storedBindings ?? [];
  if (!Array.isArray(bindings)) throw Error("Stored composition bindings must be an array");
  // An authenticated draft may already contain confirmed reschedules.
  // The persisted planned date is authoritative over the source recurrence.
  const contributions = plan.prescriptionContributions.map((c) => ({
    ...c,
    plannedLocalDate: c.persistedPlannedLocalDate ?? c.plannedLocalDate,
  }));
  const rest = protectedRestDates({ model, programStartLocalDate, range: plan.range });
  const assessment = composeProjectedWorkouts({
    contributions,
    bindings,
    availability,
    protectedDates: rest,
  });
  const status = storedBindings === null ? "unconfigured" : "configured";
  const unknown = [...assessment.unknown];
  if (status === "unconfigured" && contributions.length === 0)
    unknown.push({ code: "composition_unconfigured", severity: "unknown" });
  const conflicts = [...assessment.conflicts];
  // A composable plan is not publishable while underlying projection
  // diagnostics remain unresolved. Do not conflate this with publication.
  const ready =
    status === "configured" &&
    assessment.ready &&
    plan.conflicts.length === 0 &&
    plan.unknown.length === 0;
  return {
    status,
    revision,
    ready,
    publishEnabled: false,
    workouts: assessment.workouts,
    windowUtilization: summarizeWindowUtilization(assessment.workouts, availability),
    conflicts,
    warnings: assessment.warnings,
    unknown,
    protectedDates: rest,
  };
};
module.exports = { previewComposition, protectedRestDates };
