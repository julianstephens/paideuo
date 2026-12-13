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
  componentKey: string;
  component: string;
  field: RequiredMeasurement;
  label: string;
};

export function missingRequiredMeasurements(session: CalendarSession): MissingMeasurement[] {
  const prescription = session.prescription;
  if (session.status !== "completed" || prescription.optional || prescription.rest ||
      prescription.sessionType === "rest" || prescription.kind === "rest") return [];
  const results = new Map((session.componentResults ?? []).map(result => [result.componentKey, result]));
  const missing: MissingMeasurement[] = [];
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
    const satisfied: Record<RequiredMeasurement, boolean> = {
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
      missing.push({ componentKey: component.key, component: component.name, field, label: labels[field] });
    }
  }
  return missing;
}
