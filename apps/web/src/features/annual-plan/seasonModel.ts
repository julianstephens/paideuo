import type { PlanningVersionRef, StructuralModel } from "../programs/structuralWorkspaceModel";
import type { EditBasis } from "../programs/structuralEditingModel";
import { instanceEditable } from "../programs/structuralEditingModel.ts";
import { sameRef, validRef } from "../programs/sessionReuseModel.ts";
import type { FieldDefinition } from "../measurements/measurements";

export const goalCategories = [
  "climbing",
  "strength",
  "conditioning",
  "mobility",
  "recovery",
  "other",
] as const;
export const goalStatuses = ["planned", "active", "achieved", "abandoned", "archived"] as const;
export const seasonKinds = [
  "phase",
  "competition",
  "camp",
  "benchmark",
  "break",
  "intention",
] as const;
export const seasonStatuses = ["tentative", "confirmed", "cancelled", "archived"] as const;
export type Goal = {
  title: string;
  category: (typeof goalCategories)[number];
  targetDate: string | null;
  target:
    | { kind: "milestone"; description: string }
    | {
        kind: "numeric";
        comparison: "at_least" | "at_most" | "equal";
        value: number;
        unit: string;
        fieldKey?: string;
      };
  status: (typeof goalStatuses)[number];
  evidenceReferences: string[];
  metricDefinitionId?: string;
  context?: string;
};
export type SeasonEntry = {
  title: string;
  kind: (typeof seasonKinds)[number];
  startLocalDate: string;
  endLocalDate: string;
  status: (typeof seasonStatuses)[number];
  context?: string;
  programId?: string;
  goalReferences?: PlanningVersionRef[];
};
export type Payloads = { trainingGoal: Goal; seasonPlanEntry: SeasonEntry };
export type Kind = keyof Payloads;
export type Version<K extends Kind> = PlanningVersionRef & {
  kind: K;
  operationId: string;
  payload: Payloads[K];
};
export type Chain<K extends Kind> = { key: string; latest: Version<K>; versions: Version<K>[] };
export type Workspace = { [K in Kind]: Chain<K>[] };
export type SaveRequest<K extends Kind> = {
  kind: K;
  key: string;
  expectedVersion: number;
  operationId: string;
  payload: Payloads[K];
};
export const ref = (v: PlanningVersionRef): PlanningVersionRef => ({
  key: v.key,
  version: v.version,
  contentHash: v.contentHash,
});
export const validDate = (s: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const validText = (s: unknown, max: number) =>
  typeof s === "string" && !!s.trim() && s.length <= max;
const validId = (s: string) => /^[A-Za-z0-9]{15}$/.test(s);
export const fieldUnit = (field: FieldDefinition) =>
  field.unit || (field.type === "duration" ? "seconds" : "unitless");
export const numericFields = (fields: FieldDefinition[]) =>
  fields.filter((f) => f.type === "number" || f.type === "duration");
export const goalTargetText = (p: Goal) =>
  p.target.kind === "milestone"
    ? p.target.description
    : `${{ at_least: "≥", at_most: "≤", equal: "=" }[p.target.comparison]} ${p.target.value}${p.target.unit === "unitless" ? "" : " " + p.target.unit}`;
export const goalAvailable = (g: Version<"trainingGoal">) => g.payload.status !== "archived";
export const resolveGoal = (goals: Chain<"trainingGoal">[], r: PlanningVersionRef) =>
  goals.find((g) => g.key === r.key)?.versions.find((v) => sameRef(v, r));
export const validateGoal = (g: Goal) => {
  if (!validText(g.title, 200)) return "Enter a goal name (1–200 characters).";
  if (!goalCategories.includes(g.category) || !goalStatuses.includes(g.status))
    return "Choose a valid category and status.";
  if (g.targetDate !== null && !validDate(g.targetDate)) return "Enter a valid target date.";
  if (g.context !== undefined && !validText(g.context, 2000))
    return "Evidence criteria must be 1–2000 characters.";
  if (g.target.kind === "milestone") {
    if (
      !validText(g.target.description, 2000) ||
      g.metricDefinitionId !== undefined ||
      g.evidenceReferences.length
    )
      return "Describe the milestone and remove any numeric metric evidence.";
  } else if (
    g.target.kind !== "numeric" ||
    !Number.isFinite(g.target.value) ||
    !validText(g.target.unit, 64) ||
    !["at_least", "at_most", "equal"].includes(g.target.comparison)
  )
    return "Enter a finite target value, comparison and unit.";
  if (
    g.metricDefinitionId !== undefined &&
    (!validId(g.metricDefinitionId) || g.target.kind !== "numeric" || !g.target.fieldKey)
  )
    return "Choose a metric field.";
  if (
    !Array.isArray(g.evidenceReferences) ||
    g.evidenceReferences.length > 100 ||
    new Set(g.evidenceReferences).size !== g.evidenceReferences.length ||
    g.evidenceReferences.some((e) => !validId(e)) ||
    (g.evidenceReferences.length && !g.metricDefinitionId)
  )
    return "Evidence must belong to the selected metric.";
  return undefined;
};
export const validateSeason = (s: SeasonEntry) => {
  if (!validText(s.title, 200)) return "Enter a name (1–200 characters).";
  if (!seasonKinds.includes(s.kind) || !seasonStatuses.includes(s.status))
    return "Choose a valid type and status.";
  if (
    !validDate(s.startLocalDate) ||
    !validDate(s.endLocalDate) ||
    s.startLocalDate > s.endLocalDate
  )
    return "Choose a valid inclusive date range.";
  if (s.context !== undefined && !validText(s.context, 2000))
    return "Notes must be 1–2000 characters.";
  if (s.programId !== undefined && !validId(s.programId)) return "Choose an owned program.";
  const refs = s.goalReferences ?? [];
  if (
    refs.length > 100 ||
    refs.some((r) => !validRef(r)) ||
    new Set(refs.map((r) => r.key)).size !== refs.length
  )
    return "Choose distinct, exact goal versions.";
  return undefined;
};
export const validVersion = <K extends Kind>(kind: K, v: Version<K>) => {
  try {
    return (
      validRef(v) &&
      v.kind === kind &&
      typeof v.operationId === "string" &&
      !!v.operationId &&
      (kind === "trainingGoal"
        ? !validateGoal(v.payload as Goal)
        : !validateSeason(v.payload as SeasonEntry))
    );
  } catch {
    return false;
  }
};
export const parseWorkspace = (raw: Workspace): Workspace => {
  for (const kind of ["trainingGoal", "seasonPlanEntry"] as const) {
    const chains = raw?.[kind] as Chain<typeof kind>[];
    if (
      !Array.isArray(chains) ||
      new Set(chains.map((c) => c.key)).size !== chains.length ||
      chains.some(
        (c) =>
          !validVersion(kind, c.latest) ||
          c.key !== c.latest.key ||
          !Array.isArray(c.versions) ||
          !c.versions.length ||
          c.versions.some(
            (v, i) => !validVersion(kind, v) || v.key !== c.key || v.version !== i + 1,
          ) ||
          !sameRef(c.latest, c.versions.at(-1)),
      )
    )
      throw Error("Planning library could not be verified.");
  }
  return raw;
};
const sort = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sort)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => [k, sort(x)]),
        )
      : v;
export const verifiedReceipt = <K extends Kind>(request: SaveRequest<K>, v: Version<K>) => {
  if (
    !validVersion(request.kind, v) ||
    v.key !== request.key ||
    v.version !== request.expectedVersion + 1 ||
    v.operationId !== request.operationId ||
    JSON.stringify(sort(v.payload)) !== JSON.stringify(sort(request.payload))
  )
    throw Error("Planning save receipt could not be verified.");
  return v;
};
export type GoalBinding = { goal: PlanningVersionRef; cycleKey?: string };
export const goalBindings = (model: StructuralModel) =>
  (model.planning?.goalBindings ?? []).filter((b) => validRef(b.goal)) as GoalBinding[];
// Published working copies must not silently change goals for already elapsed scopes.
export const scopeEditable = (model: StructuralModel, basis: EditBasis, cycleKey?: string) => {
  if (cycleKey && !model.cycles.some((c) => c.key === cycleKey)) return false;
  if (!basis.published) return true;
  const instances = model.instances.filter(
    (i) => cycleKey === undefined || i.cycleKey === cycleKey,
  );
  return instances.length > 0 && instances.every((i) => instanceEditable(i, basis));
};
export const setGoalBinding = (
  model: StructuralModel,
  basis: EditBasis,
  cycleKey: string | undefined,
  key: string,
  version?: Version<"trainingGoal">,
): StructuralModel => {
  if (!scopeEditable(model, basis, cycleKey)) throw Error("The scope includes protected history.");
  if (
    version &&
    (!validVersion("trainingGoal", version) || !goalAvailable(version) || version.key !== key)
  )
    throw Error("An exact, non-archived goal version is required.");
  const retained = (model.planning?.goalBindings ?? []).filter(
    (b) => !(b.cycleKey === cycleKey && validRef(b.goal) && b.goal.key === key),
  );
  return {
    ...model,
    planning: {
      ...model.planning,
      goalBindings: [
        ...retained,
        ...(version ? [{ goal: ref(version), ...(cycleKey ? { cycleKey } : {}) }] : []),
      ],
    },
  };
};
