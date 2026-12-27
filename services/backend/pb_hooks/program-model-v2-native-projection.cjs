/* oxlint-disable import/no-commonjs */
// Calendar-compatible projection of a verified native execution. Raw member
// snapshots and evidence remain sealed; only the presentation keys are mapped.
const { serialize } = require("./program-model-v2-domain.cjs");
const {
  validatePublishedExecution,
} = require("./program-model-v2-published-execution-contract.cjs");
const { parseTiming } = require("./workout-timing.cjs");
const { validateRuntimeEvidence } = require("./program-model-v2-runtime.cjs");
const { hasActual, projectedExecution } = require("./component-execution.cjs");
const types = new Set(["climbing", "strength", "conditioning", "mobility", "other"]);
const object = (x) => x && typeof x === "object" && !Array.isArray(x);
const key = (x) => typeof x === "string" && !!x.trim();
const equal = (a, b) => serialize(a) === serialize(b);
const distinct = (values) => [
  ...new Map(values.map((value) => [serialize(value), value])).values(),
];
const fail = () => {
  throw Error("Native V2 execution cannot be projected without reconciliation.");
};
const remap = (value, keys) => {
  const mapped = keys.get(value?.componentKey);
  if (!mapped) fail();
  return { ...value, componentKey: mapped };
};
const group = (published) => {
  validatePublishedExecution(published);
  const members = [...published.members].sort((a, b) => a.order - b.order);
  const components = [],
    keysByMember = new Map();
  for (const member of members) {
    const p = member.prescriptionSnapshot;
    // Minimal authoring snapshots may be published but are not timer-ready.
    // Do not invent missing components, session type or prescription content.
    if (
      !key(p.title) ||
      !types.has(p.sessionType) ||
      !Array.isArray(p.components) ||
      !p.components.length ||
      (p.requiredMeasurements != null && !Array.isArray(p.requiredMeasurements))
    )
      fail();
    const keys = new Map();
    for (const component of p.components) {
      if (
        !object(component) ||
        !key(component.key) ||
        keys.has(component.key) ||
        !key(component.name)
      )
        fail();
      if (
        component.routine != null &&
        (!object(component.routine) ||
          !key(component.routine.id) ||
          !key(component.routine.name) ||
          !Number.isSafeInteger(component.routine.round) ||
          component.routine.round < 1)
      )
        fail();
      const localKey = "v2-component:" + components.length;
      keys.set(component.key, localKey);
      components.push({
        ...component,
        key: localKey,
        ...(!member.required ? { optional: true } : {}),
        ...(component.routine
          ? {
              routine: {
                ...component.routine,
                id: "v2-routine:" + member.order + ":" + component.routine.id,
              },
            }
          : {}),
      });
    }
    keysByMember.set(member.componentKey, keys);
  }
  const snapshots = members.map((m) => m.prescriptionSnapshot);
  const prescription = {
    ...snapshots[0],
    title: snapshots.map((p) => p.title).join(" / "),
    sessionType: snapshots.every((p) => p.sessionType === snapshots[0].sessionType)
      ? snapshots[0].sessionType
      : "other",
    optional: members.every((m) => !m.required || m.prescriptionSnapshot.optional === true),
    requiredMeasurements: distinct(snapshots.flatMap((p) => p.requiredMeasurements ?? [])),
    components,
  };
  if (members.length > 1) {
    // A composed workout has a period only if every sealed member agrees.
    if (snapshots.some((p) => p.trainingPeriod !== snapshots[0].trainingPeriod))
      delete prescription.trainingPeriod;
    for (const field of ["description", "notes"])
      prescription[field] = snapshots
        .map((p) => p[field])
        .filter((v) => typeof v === "string")
        .join("\n");
    for (const field of ["plannedDurationMin", "plannedDurationMax"]) {
      const values = snapshots.map((p) => p[field]);
      const sum = values.reduce(
        (total, v) => total + (Number.isSafeInteger(v) && v >= 0 ? v : 0),
        0,
      );
      prescription[field] =
        values.every((v) => Number.isSafeInteger(v) && v >= 0) && Number.isSafeInteger(sum)
          ? sum
          : null;
    }
    for (const field of ["plannedRpeMin", "plannedRpeMax", "plannedIntensity"])
      if (snapshots.some((p) => !equal(p[field], snapshots[0][field]))) prescription[field] = null;
  }
  return { members, keysByMember, prescription };
};
const actual = (a, keys) => ({
  componentKey: remap(a, keys).componentKey,
  load: a.load ?? null,
  sets: a.sets ?? null,
  reps: a.reps ?? null,
  rpe: a.rpe ?? null,
  durationMin: a.durationMin ?? null,
  rounds: a.rounds ?? null,
  runningMin: null,
  walkingMin: null,
  continuousBoutMin: null,
  aerobicModality: null,
  notes: a.notes ?? "",
  observation: null,
  ...(a.strengthSets?.length
    ? {
        strengthSets: a.strengthSets.map((s) => ({
          ...s,
          load: s.load ?? null,
          reps: s.reps ?? null,
          rpe: s.rpe ?? null,
          recordedAt: s.recordedAt ?? null,
          notes: s.notes ?? "",
        })),
      }
    : {}),
});
const project = (published, attempt) => {
  const { members, keysByMember, prescription } = group(published);
  if (!attempt) return { prescription, status: "planned", completion: null, componentResults: [] };
  if (!validateRuntimeEvidence(attempt, published)) fail();
  const byMember = new Map(attempt.componentResults.map((c) => [c.componentKey, c.result]));
  const componentResults = [],
    componentExecutions = [],
    aerobicMeasurements = [],
    unavailableMeasurements = [],
    sections = [];
  for (const member of members) {
    const result = byMember.get(member.componentKey),
      keys = keysByMember.get(member.componentKey);
    for (const c of result.components) {
      if (hasActual(c)) componentResults.push(actual(c.actual, keys));
      const execution = projectedExecution(c, keys.get(c.componentKey));
      if (execution) componentExecutions.push(execution);
    }
    for (const log of result.completion.aerobicMeasurements)
      aerobicMeasurements.push(remap(log, keys));
    for (const item of result.completion.unavailableMeasurements ?? []) {
      const measurement = item.measurement;
      unavailableMeasurements.push(
        measurement.scope === "session" ? item : { ...item, measurement: remap(measurement, keys) },
      );
    }
    for (const section of result.completion.timing.sections) {
      const target = section.target;
      if (target.kind === "routine") {
        sections.push({
          ...section,
          target: { ...target, id: "v2-routine:" + member.order + ":" + target.id },
        });
      } else {
        const key = keys.get(target.key);
        if (!key) fail();
        sections.push({ ...section, target: { ...target, key } });
      }
    }
  }
  // Timing and session RPE describe the execution, not each member. Combining
  // intervals must not double count or silently accept globally overlapping work.
  sections.sort((a, b) => a.startedAt - b.startedAt || a.stoppedAt - b.stoppedAt);
  const shared = byMember.get(members[0].componentKey).completion;
  // Derive display labels from the sealed prescription, just as the legacy
  // workout endpoint does. Android journals carry identity and timestamps.
  let timing;
  try {
    timing = parseTiming({ ...shared.timing, sections }, prescription.components);
  } catch {
    fail();
  }
  return {
    prescription,
    status: "completed",
    componentResults,
    ...(componentExecutions.length ? { componentExecutions } : {}),
    completion: {
      ...shared,
      actualDurationMin: Math.round(shared.timing.activeDurationMs / 60000),
      sessionRpe: shared.sessionRpe ?? null,
      aerobicMeasurements,
      unavailableMeasurements: distinct(unavailableMeasurements),
      timing,
    },
  };
};
module.exports = { project };
