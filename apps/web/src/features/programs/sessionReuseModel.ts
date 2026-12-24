import type { PhaseComponent, PhaseWorkout } from "./PhasePatternEditor";
import { copyPhaseComponents, expandRoutine } from "./phaseRoutineComponents.ts";
import type {
  PlanningVersionRef,
  SourceComponent,
  SourcePrescription,
  StructuralModel,
  CycleInstance,
} from "./structuralWorkspaceModel";
import { sourceDays } from "./structuralWorkspaceModel.ts";

export type SessionVersion = PlanningVersionRef & {
  kind: "sessionPrescription";
  payload: {
    title: string;
    status: "active" | "archived";
    prescription: SourcePrescription;
    context?: string;
  };
};
export type SessionChain = { key: string; latest: SessionVersion; versions: SessionVersion[] };
export const versionRef = (v: SessionVersion): PlanningVersionRef => ({
  key: v.key,
  version: v.version,
  contentHash: v.contentHash,
});
export const sameRef = (a?: PlanningVersionRef | null, b?: PlanningVersionRef | null) =>
  !!a && !!b && a.key === b.key && a.version === b.version && a.contentHash === b.contentHash;
export const validRef = (r: unknown): r is PlanningVersionRef => {
  const v = r as PlanningVersionRef | undefined;
  return (
    !!v &&
    typeof v.key === "string" &&
    Number.isSafeInteger(v.version) &&
    v.version > 0 &&
    /^[a-f0-9]{64}$/.test(v.contentHash)
  );
};
export const validVersion = (v: SessionVersion) =>
  validRef(v) &&
  v.kind === "sessionPrescription" &&
  ["active", "archived"].includes(v.payload?.status) &&
  typeof v.payload?.title === "string" &&
  v.payload.prescription?.title === v.payload.title &&
  Array.isArray(v.payload.prescription?.components);
export const parseSessionLibrary = (raw: {
  sessionPrescription?: SessionChain[];
}): SessionChain[] => {
  if (
    !Array.isArray(raw.sessionPrescription) ||
    raw.sessionPrescription.some(
      (c) =>
        !validVersion(c.latest) ||
        c.key !== c.latest.key ||
        !Array.isArray(c.versions) ||
        !c.versions.length ||
        c.versions.some((v, i) => !validVersion(v) || v.key !== c.key || v.version !== i + 1) ||
        !sameRef(c.latest, c.versions.at(-1)),
    )
  )
    throw Error("Session library could not be verified.");
  return raw.sessionPrescription;
};
export const prescriptionContent = (source: SourcePrescription): SourcePrescription => {
  const { trainingPeriod: _, ...content } = source;
  return JSON.parse(JSON.stringify(content)) as SourcePrescription;
};
export const pinForSession = (
  model: StructuralModel,
  cycle: CycleInstance,
  day: number,
  assignment: string,
) => {
  const s = sourceDays(model, cycle)
    .find((d) => d.index === day)
    ?.sessions.find((s) => s.key === assignment);
  if (!s) return undefined;
  const link = model.planning?.prescriptionLinks?.find((l) =>
    s.trackKey
      ? l.trackKey === s.trackKey && l.ruleKey === s.ruleKey
      : l.cycleKey === cycle.cycleKey && l.dayIndex === day && l.assignmentKey === assignment,
  );
  return validRef(link?.prescription) ? link.prescription : undefined;
};
export const phaseComponent = (c: SourceComponent): PhaseComponent => ({
  ...c,
  title: c.name,
  durationMinutes: c.durationMin ?? undefined,
  durationMaxMinutes: c.durationMax,
  classification: c.classification ?? undefined,
});
export const sourceComponent = (c: PhaseComponent): SourceComponent => {
  const { title, durationMinutes, durationMaxMinutes, ...rest } = c;
  return {
    ...rest,
    name: title,
    instructions: c.instructions ?? "",
    durationMin: durationMinutes ?? null,
    ...(durationMaxMinutes !== undefined ? { durationMax: durationMaxMinutes } : {}),
  };
};
const componentKey = () => "component-" + crypto.randomUUID();
export const copySessionContent = (p: SourcePrescription): SourcePrescription => ({
  ...structuredClone(p),
  components: (() => {
    const routines = new Map<string, string>();
    return (p.components ?? []).map((source) => {
      const c = structuredClone(source);
      if (c.routine) {
        if (!routines.has(c.routine.id))
          routines.set(c.routine.id, "routine-" + crypto.randomUUID());
        c.routine.id = routines.get(c.routine.id)!;
      }
      return { ...c, key: componentKey() };
    });
  })(),
});
export const templateContent = (
  p: Omit<PhaseWorkout, "key" | "type" | "components"> & {
    components: Omit<PhaseComponent, "key">[];
  },
): SourcePrescription => ({
  title: p.title,
  sessionType: p.sessionType ?? "other",
  description: "",
  notes: p.notes ?? "",
  plannedDurationMin: p.durationMinutes ?? null,
  plannedDurationMax: p.durationMaxMinutes ?? p.durationMinutes ?? null,
  plannedIntensity: p.plannedIntensity ?? null,
  plannedRpeMin: p.plannedRpeMin ?? null,
  plannedRpeMax: p.plannedRpeMax ?? null,
  requiredMeasurements: p.requiredMeasurements ?? [],
  optional: p.priority === "optional",
  trainingPeriod: p.trainingPeriod,
  components: copyPhaseComponents(p.components, componentKey).map(sourceComponent),
});
export const routineContent = (
  source: Omit<PhaseComponent, "key">[],
  name: string,
  rounds: number,
  available: number,
) => expandRoutine(source, name, rounds, available, componentKey).map(sourceComponent);
