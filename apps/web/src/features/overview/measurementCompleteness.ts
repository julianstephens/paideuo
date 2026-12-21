import { samplingCues, workOffsetSeconds } from "../calendar/aerobicMeasurements.ts";
import type { CalendarSession } from "../calendar/scheduling";
import type { RequiredMeasurement } from "../prescriptions/components";

const labels: Record<RequiredMeasurement, string> = {
  duration: "Component duration",
  sets: "Actual set count",
  reps: "Actual repetitions",
  load: "Actual load",
  rpe: "Component RPE",
  aerobicWatts: "Cycling power observation",
  aerobicTalk: "Talk-test observation",
};
const number = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const text = (value: unknown): boolean => typeof value === "string" && !!value.trim();
const rpe = (value: unknown): boolean => number(value) && value >= 1 && value <= 10;
const load = (value: { value: number; unit: string } | null | undefined): boolean =>
  !!value && number(value.value) && text(value.unit);

export type MissingMeasurement = {
  measurement: NonNullable<
    NonNullable<CalendarSession["completion"]>["unavailableMeasurements"]
  >[number]["measurement"];
  component: string;
  field: RequiredMeasurement | "watts" | "talk";
  label: string;
};

export type IndeterminateMeasurement = { componentKey: string; component: string; reason: string };
export type MeasurementCompleteness = {
  missing: MissingMeasurement[];
  indeterminate: IndeterminateMeasurement[];
  state: "complete" | "incomplete" | "resolved-unavailable" | "indeterminate" | "not-applicable";
};
export const evaluateMeasurementCompleteness = (
  session: CalendarSession,
): MeasurementCompleteness => {
  const indeterminate: IndeterminateMeasurement[] = [];
  const allMissing = collectMissing(session, true, indeterminate);
  const missing = allMissing.filter(
    (item) =>
      !session.completion?.unavailableMeasurements?.some((value) =>
        sameMeasurement(value.measurement, item.measurement),
      ),
  );
  const prescription = session.prescription;
  const applicable =
    session.status === "completed" &&
    !prescription.optional &&
    !prescription.rest &&
    prescription.sessionType !== "rest" &&
    prescription.kind !== "rest";
  return {
    missing,
    indeterminate,
    state: !applicable
      ? "not-applicable"
      : missing.length
        ? "incomplete"
        : indeterminate.length
          ? "indeterminate"
          : allMissing.length
            ? "resolved-unavailable"
            : "complete",
  };
};
export const missingRequiredMeasurements = (
  session: CalendarSession,
  includeUnavailable = false,
): MissingMeasurement[] => {
  return collectMissing(session, includeUnavailable, []);
};
const collectMissing = (
  session: CalendarSession,
  includeUnavailable: boolean,
  indeterminate: IndeterminateMeasurement[],
): MissingMeasurement[] => {
  const prescription = session.prescription;
  if (
    session.status !== "completed" ||
    prescription.optional ||
    prescription.rest ||
    prescription.sessionType === "rest" ||
    prescription.kind === "rest"
  )
    return [];
  const results = new Map(
    (session.componentResults ?? []).map((result) => [result.componentKey, result]),
  );
  const missing: MissingMeasurement[] = [];
  const unavailable = (measurement: MissingMeasurement["measurement"]) =>
    !includeUnavailable &&
    session.completion?.unavailableMeasurements?.some((item) =>
      sameMeasurement(item.measurement, measurement),
    );
  for (const field of new Set(prescription.requiredMeasurements ?? [])) {
    if (field !== "duration" && field !== "rpe") continue;
    const measurement = { scope: "session" as const, field };
    if (
      (field === "duration"
        ? number(session.completion?.actualDurationMin)
        : rpe(session.completion?.sessionRpe)) ||
      unavailable(measurement)
    )
      continue;
    missing.push({
      measurement,
      component: "Session",
      field,
      label: field === "duration" ? "Actual duration" : "Session RPE",
    });
  }
  for (const component of prescription.components ?? []) {
    if (component.optional || !component.key) continue;
    const result = results.get(component.key);
    const sets = result?.strengthSets ?? [];
    const allSets = (predicate: (set: (typeof sets)[number]) => boolean) =>
      sets.length > 0 &&
      (!number(result?.sets) || result.sets <= sets.length) &&
      sets.every(predicate);
    const noSets = result?.sets === 0 && sets.length === 0;
    const protocol = component.samplingProtocol;
    const logs = (session.completion?.aerobicMeasurements ?? []).filter(
      (log) =>
        log.componentKey === component.key &&
        protocol &&
        log.protocol.kind === protocol.kind &&
        (log.protocol.intervalMinutes ?? null) === (protocol.intervalMinutes ?? null),
    );
    const satisfied: Record<RequiredMeasurement, boolean> = {
      duration: number(result?.durationMin),
      sets: number(result?.sets) || sets.length > 0,
      reps: noSets || text(result?.reps) || allSets((set) => text(set.reps)),
      load: noSets || load(result?.load) || allSets((set) => load(set.load)),
      rpe: noSets || rpe(result?.rpe) || allSets((set) => rpe(set.rpe)),
      aerobicWatts: logs.some(
        (log) => number(log.consoleWatts) || log.samples.some((sample) => number(sample.watts)),
      ),
      aerobicTalk: logs.some((log) =>
        log.samples.some((sample) => ["POS", "EQ", "NEG"].includes(sample.talk ?? "")),
      ),
    };
    for (const field of new Set(component.targets?.requiredMeasurements ?? [])) {
      if (!Object.hasOwn(labels, field) || satisfied[field]) continue;
      const measurement = { scope: "component" as const, componentKey: component.key, field };
      if (unavailable(measurement)) continue;
      missing.push({ measurement, component: component.name, field, label: labels[field] });
    }
    if (!protocol?.requiredCueMeasurements?.length || protocol.kind === "run_walk") continue;
    const sections = (session.completion?.timing?.sections ?? []).filter(
      (s) => s.target.kind === "component" && s.target.key === component.key,
    );
    const actual = sections.length
      ? Math.max(
          ...sections.map((s) =>
            Math.max(0, (s.activeDurationMs ?? s.stoppedAt - s.startedAt) / 1000),
          ),
        )
      : number(result?.durationMin)
        ? result.durationMin * 60
        : null;
    if (actual == null) {
      indeterminate.push({
        componentKey: component.key,
        component: component.name,
        reason:
          "Actual component duration is unknown; reached sampling cues cannot be established.",
      });
      continue;
    }
    const reached = Math.max(0, actual - workOffsetSeconds(component));
    for (const cue of samplingCues(protocol, component, reached).filter(
      (c) => c.seconds > 0 && c.seconds <= reached,
    )) {
      const cueKey =
        cue.minute != null
          ? `bout:${cue.bout}:minute:${cue.minute}`
          : cue.phase != null
            ? `bout:${cue.bout}:${cue.phase}`
            : `elapsed:${cue.seconds}`;
      for (const field of new Set(protocol.requiredCueMeasurements)) {
        if (!(field === "watts" ? cue.power : cue.talk)) continue;
        const measurement = { scope: "cue" as const, componentKey: component.key, cueKey, field };
        const recorded = logs.some((log) =>
          log.samples.some((sample) => {
            const matches =
              cue.minute != null
                ? sample.bout === cue.bout && sample.minute === cue.minute
                : cue.phase != null
                  ? sample.bout === cue.bout && sample.phase === cue.phase
                  : (sample.cueSeconds ?? sample.elapsedSeconds) === cue.seconds;
            return (
              matches &&
              (field === "watts"
                ? number(sample.watts)
                : ["POS", "EQ", "NEG"].includes(sample.talk ?? ""))
            );
          }),
        );
        if (
          !recorded &&
          !unavailable(measurement) &&
          !missing.some((item) => sameMeasurement(item.measurement, measurement))
        ) {
          missing.push({
            measurement,
            component: component.name,
            field,
            label: `${field === "watts" ? "Power" : "Talk test"} · ${cueKey}`,
          });
        }
      }
    }
  }
  return missing;
};

export const measurementKey = (measurement: MissingMeasurement["measurement"]) =>
  JSON.stringify(
    measurement.scope === "session"
      ? ["session", measurement.field]
      : [
          measurement.scope,
          measurement.componentKey,
          ...(measurement.scope === "cue" ? [measurement.cueKey] : []),
          measurement.field,
        ],
  );
export const sameMeasurement = (
  left: MissingMeasurement["measurement"],
  right: MissingMeasurement["measurement"],
) => measurementKey(left) === measurementKey(right);

// Persisted records use the server projection. The fallback supports older servers;
// draft evaluation deliberately remains local and never consults a saved projection.
export const persistedMeasurementCompleteness = (
  session: CalendarSession,
): MeasurementCompleteness => {
  const projection = session.measurementCompleteness;
  if (!projection) return evaluateMeasurementCompleteness(session);
  return {
    state: projection.state,
    indeterminate: projection.indeterminate,
    missing: projection.outcomes
      .filter((item) => item.state === "missing")
      .map((item) => {
        const measurement = item.measurement;
        const field = measurement.field;
        const label =
          measurement.scope === "session"
            ? field === "duration"
              ? "Actual duration"
              : "Session RPE"
            : measurement.scope === "cue"
              ? (field === "watts" ? "Power" : "Talk test") + " · " + measurement.cueKey
              : labels[measurement.field];
        return { measurement, component: item.component, field, label };
      }),
  };
};
