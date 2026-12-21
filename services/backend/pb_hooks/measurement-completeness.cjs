/* oxlint-disable import/no-commonjs */
const { reachedCueRequirements, actualComponentSeconds } = require(
  typeof __hooks === "undefined" ? "./required-cues.cjs" : __hooks + "/required-cues.cjs",
);
const number = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const text = (value) => typeof value === "string" && !!value.trim();
const rpe = (value) => number(value) && value >= 1 && value <= 10;
const load = (value) => !!value && number(value.value) && text(value.unit);
const talk = (value) => ["POS", "EQ", "NEG"].includes(value);
const measurementKey = (m) =>
  JSON.stringify([m.scope, m.componentKey ?? null, m.cueKey ?? null, m.field]);

// Pure projection over the scheduled snapshot and persisted actuals. Dispositions
// are evidence about missing data, not actual measurements.
const evaluateCompleteness = ({ prescription = {}, status, completion, componentResults = [] }) => {
  const outcomes = [],
    indeterminate = [];
  const dispositions = new Map(
    (completion?.unavailableMeasurements ?? []).map((d) => [
      measurementKey(d.measurement),
      d.reason,
    ]),
  );
  const applicable =
    status === "completed" &&
    !prescription.optional &&
    !prescription.rest &&
    prescription.sessionType !== "rest" &&
    prescription.kind !== "rest";
  const seen = new Set();
  const add = (measurement, component, recorded) => {
    const key = measurementKey(measurement);
    if (seen.has(key)) return;
    seen.add(key);
    const reason = dispositions.get(key);
    outcomes.push({
      measurement,
      component,
      state: recorded ? "recorded" : reason ? "unavailable" : "missing",
      ...(!recorded && reason ? { reason } : {}),
    });
  };
  if (applicable) {
    for (const field of new Set(prescription.requiredMeasurements ?? [])) {
      if (!["duration", "rpe"].includes(field)) continue;
      add(
        { scope: "session", field },
        "Session",
        field === "duration" ? number(completion?.actualDurationMin) : rpe(completion?.sessionRpe),
      );
    }
    const results = new Map(componentResults.map((result) => [result.componentKey, result]));
    for (const component of prescription.components ?? []) {
      if (!component.key || component.optional) continue;
      const result = results.get(component.key);
      const sets = result?.strengthSets ?? [];
      const allSets = (predicate) =>
        sets.length > 0 &&
        (!number(result?.sets) || result.sets <= sets.length) &&
        sets.every(predicate);
      const noSets = result?.sets === 0 && !sets.length;
      const protocol = component.samplingProtocol;
      const logs = (completion?.aerobicMeasurements ?? []).filter(
        (log) =>
          log.componentKey === component.key &&
          protocol &&
          log.protocol.kind === protocol.kind &&
          (log.protocol.intervalMinutes ?? null) === (protocol.intervalMinutes ?? null),
      );
      const samples = logs.flatMap((log) => log.samples ?? []);
      const satisfied = {
        duration: number(result?.durationMin),
        sets: number(result?.sets) || sets.length > 0,
        reps: noSets || text(result?.reps) || allSets((set) => text(set.reps)),
        load: noSets || load(result?.load) || allSets((set) => load(set.load)),
        rpe: noSets || rpe(result?.rpe) || allSets((set) => rpe(set.rpe)),
        aerobicWatts:
          logs.some((log) => number(log.consoleWatts)) || samples.some((s) => number(s.watts)),
        aerobicTalk: samples.some((s) => talk(s.talk)),
      };
      for (const field of new Set(component.targets?.requiredMeasurements ?? [])) {
        if (Object.hasOwn(satisfied, field))
          add(
            { scope: "component", componentKey: component.key, field },
            component.name,
            satisfied[field],
          );
      }
      if (!protocol?.requiredCueMeasurements?.length || protocol.kind === "run_walk") continue;
      if (actualComponentSeconds(component, completion, result) === null) {
        indeterminate.push({
          componentKey: component.key,
          component: component.name,
          reason:
            "Actual component duration is unknown; reached sampling cues cannot be established.",
        });
        continue;
      }
      for (const cue of reachedCueRequirements(component, completion, result)) {
        const parts = cue.cueKey.split(":");
        const recorded = samples.some((sample) => {
          const matches =
            parts[0] === "elapsed"
              ? (sample.cueSeconds ?? sample.elapsedSeconds) === cue.seconds
              : sample.bout === Number(parts[1]) &&
                (parts[2] === "minute"
                  ? sample.minute === Number(parts[3])
                  : sample.phase === parts[2]);
          return matches && (cue.field === "watts" ? number(sample.watts) : talk(sample.talk));
        });
        add(
          { scope: "cue", componentKey: component.key, cueKey: cue.cueKey, field: cue.field },
          component.name,
          recorded,
        );
      }
    }
  }
  const counts = {
    eligible: outcomes.length,
    recorded: 0,
    missing: 0,
    unavailable: 0,
    indeterminate: indeterminate.length,
  };
  for (const outcome of outcomes) counts[outcome.state]++;
  return {
    state: !applicable
      ? "not-applicable"
      : counts.missing
        ? "incomplete"
        : counts.indeterminate
          ? "indeterminate"
          : counts.unavailable
            ? "resolved-unavailable"
            : "complete",
    outcomes,
    indeterminate,
    counts,
  };
};
module.exports = { evaluateCompleteness, measurementKey };
