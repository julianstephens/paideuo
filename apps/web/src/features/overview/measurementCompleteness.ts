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
  aerobicPowerCues: "Power observations at prescribed work-minute cues",
};
const number = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const text = (value: unknown): boolean => typeof value === "string" && !!value.trim();
const rpe = (value: unknown): boolean => number(value) && value >= 1 && value <= 10;
const load = (value: { value: number; unit: string } | null | undefined): boolean =>
  !!value && number(value.value) && text(value.unit);

export type MissingMeasurement = {
  measurement: NonNullable<NonNullable<CalendarSession["completion"]>["unavailableMeasurements"]>[number]["measurement"];
  component: string;
  field: RequiredMeasurement;
  label: string;
};

export function missingRequiredMeasurements(session: CalendarSession, includeUnavailable = false): MissingMeasurement[] {
  const prescription = session.prescription;
  if (session.status !== "completed" || prescription.optional || prescription.rest ||
      prescription.sessionType === "rest" || prescription.kind === "rest") return [];
  const results = new Map((session.componentResults ?? []).map(result => [result.componentKey, result]));
  const missing: MissingMeasurement[] = [];
  const unavailable = (measurement: MissingMeasurement["measurement"]) => !includeUnavailable && session.completion?.unavailableMeasurements?.some(item => sameMeasurement(item.measurement, measurement));
  for (const field of new Set(prescription.requiredMeasurements ?? [])) {
    const measurement = { scope: "session" as const, field };
    if ((field === "duration" ? number(session.completion?.actualDurationMin) : rpe(session.completion?.sessionRpe)) || unavailable(measurement)) continue;
    missing.push({ measurement, component: "Session", field, label: field === "duration" ? "Actual duration" : "Session RPE" });
  }
  for (const component of prescription.components ?? []) {
    if (component.optional || !component.key) continue;
    const result = results.get(component.key);
    const sets = result?.strengthSets ?? [];
    const allSets = (predicate: (set: typeof sets[number]) => boolean) =>
      sets.length > 0 && (!number(result?.sets) || result.sets <= sets.length) && sets.every(predicate);
    const noSets = result?.sets === 0 && sets.length === 0;
    const protocol = component.samplingProtocol;
    const logs = (session.completion?.aerobicMeasurements ?? []).filter(log =>
      log.componentKey === component.key && protocol && log.protocol.kind === protocol.kind &&
      (log.protocol.intervalMinutes ?? null) === (protocol.intervalMinutes ?? null));
    const durations = component.targets?.segments?.filter(segment => segment.type === "work").slice(0, 4).map(segment => segment.duration_seconds) ?? [];
    const work = durations.length ? durations : Array(Math.min(component.targets?.repetitions || 4, 4)).fill(component.targets?.work_seconds || 240);
    const slots = work.flatMap((seconds, index) => Array.from({ length: Math.min(4, Math.floor(seconds / 60)) }, (_, minute) => `${index + 1}:${minute + 1}`));
    const measuredSlots = new Set(logs.flatMap(log => log.samples.filter(sample => number(sample.watts)).map(sample => `${sample.bout}:${sample.minute}`)));
    const satisfied: Record<RequiredMeasurement, boolean> = {
      aerobicPowerCues: protocol?.kind === "cycling_4x4" && slots.length > 0 && slots.every(slot => measuredSlots.has(slot)),
      duration: number(result?.durationMin),
      sets: number(result?.sets) || sets.length > 0,
      reps: noSets || text(result?.reps) || allSets(set => text(set.reps)),
      load: noSets || load(result?.load) || allSets(set => load(set.load)),
      rpe: noSets || rpe(result?.rpe) || allSets(set => rpe(set.rpe)),
      aerobicWatts: logs.some(log => number(log.consoleWatts) || log.samples.some(sample => number(sample.watts))),
      aerobicTalk: logs.some(log => log.samples.some(sample => ["POS", "EQ", "NEG"].includes(sample.talk ?? ""))),
    };
    for (const field of new Set(component.targets?.requiredMeasurements ?? [])) {
      if (!Object.hasOwn(labels, field) || satisfied[field]) continue;
      const measurement = { scope: "component" as const, componentKey: component.key, field };
      if (unavailable(measurement)) continue;
      missing.push({ measurement, component: component.name, field, label: labels[field] });
    }
  }
  return missing;
}

export const measurementKey = (measurement: MissingMeasurement["measurement"]) => JSON.stringify(measurement.scope === "session" ? ["session", measurement.field] : ["component", measurement.componentKey, measurement.field]);
export const sameMeasurement = (left: MissingMeasurement["measurement"], right: MissingMeasurement["measurement"]) => measurementKey(left) === measurementKey(right);
