/* oxlint-disable import/no-commonjs */
const { evaluateCompleteness } = require(typeof __hooks === "undefined" ? "./measurement-completeness.cjs" : __hooks + "/measurement-completeness.cjs");
const { reachedCueRequirements, actualComponentSeconds } = require(typeof __hooks === "undefined" ? "./required-cues.cjs" : __hooks + "/required-cues.cjs");

// Consume exactly the source sessions already selected by metrics/review. In
// particular, block/week attribution is not reconstructed from calendar dates.
function analysisEvidence(sessions) {
  const counts = { eligible: 0, recorded: 0, missing: 0, unavailable: 0, indeterminate: 0 };
  const rows = [];
  const byComponent = new Map();
  let restDays = new Set(), completed = 0, strengthVolumeKg = null, measuredSets = 0;
  const bucket = name => {
    if (!byComponent.has(name)) byComponent.set(name, { name, eligible: 0, recorded: 0, missing: 0, unavailable: 0, indeterminate: 0 });
    return byComponent.get(name);
  };
  for (const session of sessions) {
    if (session.status === "rest") { restDays.add(session.scheduledDate); continue; }
    if (session.status !== "completed") continue;
    completed++;
    const projection = evaluateCompleteness(session);
    for (const key of Object.keys(counts)) counts[key] += projection.counts[key];
    const components = new Map((session.prescription.components ?? []).map(c => [c.key, c]));
    for (const outcome of projection.outcomes) {
      const component = components.get(outcome.measurement.componentKey);
      const group = bucket(outcome.measurement.scope === "session" ? "Session" : component?.classification ?? "Unclassified component");
      group.eligible++;
      group[outcome.state]++;
    }
    for (const item of projection.indeterminate) bucket(components.get(item.componentKey)?.classification ?? "Unclassified component").indeterminate++;
    // Explicit per-set recorded load × numeric reps only. No inference from
    // targets, uniform aggregates, missing sets, or non-convertible units.
    for (const result of session.componentResults ?? []) {
      const component = components.get(result.componentKey);
      if (component?.classification !== "strength" && !(component?.classification == null && component?.targets?.sets != null)) continue;
      for (const set of result.strengthSets ?? []) {
        const reps = typeof set.reps === "string" && /^\d+$/.test(set.reps.trim()) ? Number(set.reps) : null;
        const load = set.load;
        if (reps === null || !Number.isSafeInteger(reps) || !load || !Number.isFinite(load.value) || load.value < 0 || !["kg", "lb"].includes(load.unit)) continue;
        const volume = reps * load.value * (load.unit === "lb" ? 0.45359237 : 1);
        if (!Number.isFinite(volume)) continue;
        strengthVolumeKg = (strengthVolumeKg ?? 0) + volume;
        measuredSets++;
      }
    }
    // Show unreached opportunities only when a finite prescription horizon is
    // explicit. Unknown actual duration never implies a missed/unreached cue.
    const notReached = [];
    if (projection.state !== "not-applicable") for (const component of components.values()) {
      if (component.optional || !component.key || !component.samplingProtocol?.requiredCueMeasurements?.length) continue;
      const result = (session.componentResults ?? []).find(r => r.componentKey === component.key);
      const actual = actualComponentSeconds(component, session.completion, result);
      const segments = component.targets?.segments ?? [];
      const planned = segments.length ? segments.reduce((sum, s) => sum + s.duration_seconds, 0) :
        typeof component.durationMin === "number" ? component.durationMin * 60 : null;
      if (actual === null || planned === null || planned <= actual) continue;
      const reached = new Set(reachedCueRequirements(component, session.completion, result).map(c => c.cueKey + ":" + c.field));
      for (const cue of reachedCueRequirements(component, {}, { durationMin: planned / 60 })) {
        if (!reached.has(cue.cueKey + ":" + cue.field)) notReached.push({ measurement: { scope:"cue", componentKey:component.key, cueKey:cue.cueKey, field:cue.field }, component:component.name });
      }
    }
    rows.push({ id: session.id, date: session.scheduledDate, title: session.prescription.title,
      completeness: projection, notReached, hasTiming: !!session.completion?.timing });
  }
  return { counts, groups: [...byComponent.values()], rows, restDays: restDays.size, completed, strengthVolumeKg, measuredSets };
}
module.exports = { analysisEvidence };
