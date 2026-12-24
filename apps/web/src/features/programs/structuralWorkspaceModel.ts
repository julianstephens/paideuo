import type { PhaseComponent } from "./PhasePatternEditor";

// Read and retain the canonical graph verbatim. Only explicit edits may change
// it; never rebuild prescriptions from presentation summaries or execution rows.
export type StructuralAnchor = {
  programId?: string;
  startLocalDate: string;
  endLocalDate: string | null;
  timezone: string;
  revision: number;
};
export type CycleDefinition = {
  key: string;
  kind: "macro" | "meso" | "micro";
  durationDays: number;
  objectives?: unknown[];
  parentKey?: string | null;
  position?: number;
  startOffsetDays?: number;
  revision?: number;
};
export type CycleInstance = {
  key: string;
  cycleKey: string;
  parentKey?: string | null;
  ordinal: number;
  definitionRevision?: number;
  startRelativeDay: number;
  endRelativeDayExclusive: number;
};
export type SourceComponent = Omit<
  PhaseComponent,
  "title" | "durationMinutes" | "durationMaxMinutes" | "classification"
> & {
  name: string;
  title?: string;
  durationMin?: number | null;
  durationMax?: number | null;
  classification?: PhaseComponent["classification"] | null;
};
export type SourcePrescription = {
  title: string;
  sessionType?: "climbing" | "strength" | "conditioning" | "mobility" | "other" | "rest";
  plannedDurationMin?: number | null;
  plannedDurationMax?: number | null;
  plannedIntensity?: "easy" | "moderate" | "hard" | "maximal" | null;
  plannedRpeMin?: number | null;
  plannedRpeMax?: number | null;
  requiredMeasurements?: ("duration" | "rpe")[];
  optional?: boolean;
  trainingPeriod?: string;
  description?: string;
  notes?: string;
  components?: SourceComponent[];
};
export type Assignment = {
  key: string;
  type: string;
  prescription?: SourcePrescription;
  binding?: {
    trackKey: string;
    ruleKey: string;
    activeOrdinals?: number[];
    variants?: { ordinals: number[]; ruleKey: string }[];
  };
};
export type StructuralDay = {
  cycleKey: string;
  dayIndex: number;
  kind: string;
  protectedRest?: boolean;
  recoveryAssignment?: unknown;
  prescriptions?: Assignment[];
};
export type StructuralRule = {
  key: string;
  version: number;
  when: { dayIndex: number; ordinals?: number[] };
  snapshot: SourcePrescription;
  schedulingPolicy?: string;
};
export type StructuralTrack = {
  key: string;
  scopeCycleKey: string;
  name?: string;
  temporalBasis?: string;
  range?: { mode: string };
  recurrence?: { kind: string; dayIndices: number[] };
  exceptions?: { kind: string; date: string }[];
  prescriptionRules?: StructuralRule[];
};
export type PlanningReference = {
  cycleKey?: string;
  dayIndex?: number;
  assignmentKey?: string;
  trackKey?: string;
  ruleKey?: string;
  phaseKey?: string;
  trackKeys?: string[];
  [key: string]: unknown;
};
export type PlanningVersionRef = { key: string; version: number; contentHash: string };
export type TrackColorId = "teal" | "indigo" | "amber" | "violet" | "green" | "neutral";
export type TrackPriority = "required" | "optional";
export type ProgramTrainingTrack = PlanningReference & {
  key: string;
  name: string;
  objective?: string;
  color?: TrackColorId;
  defaultPriority?: TrackPriority;
};
export type TrackPhaseBinding = PlanningReference & {
  trainingTrackKey: string;
  phaseKey: string;
  trackKeys: string[];
};
export type PlanningWindow = {
  key: string;
  startLocalTime: string;
  endLocalTime: string;
  location?: string;
  equipment?: string[];
};
export type DayPolicy = PlanningReference & {
  cycleKey: string;
  dayIndex: number;
  flexibility: "fixed" | "movable";
  windows: PlanningWindow[];
  maxDurationMinutes?: number;
  recoveryProtocol?: PlanningVersionRef;
};
export type SessionPlacement = PlanningReference & {
  cycleKey: string;
  dayIndex: number;
  assignmentKey: string;
  windowKey: string;
  startLocalTime: string;
  order: number;
  durationMinutes: number;
  flexibility: "fixed" | "movable";
  location?: string;
  equipment?: string[];
  minSpacingMinutes?: number;
};
export type StructuralModel = {
  modelVersion: 2;
  programKey: string;
  timezone: string;
  cycles: CycleDefinition[];
  instances: CycleInstance[];
  relativeDays: StructuralDay[];
  tracks: StructuralTrack[];
  contributions: unknown[];
  planning?: {
    trainingTracks?: ProgramTrainingTrack[];
    trackPhaseBindings?: TrackPhaseBinding[];
    goalBindings?: PlanningReference[];
    dayPolicies?: DayPolicy[];
    placements?: SessionPlacement[];
    prescriptionLinks?: PlanningReference[];
  };
};
export type SavedStructuralDraft = {
  draftId: string;
  draftHash: string;
  operationId: string;
  expectedPublicationVersion: number;
  expectedAuthorityBasis: string;
  effectiveLocalDate: string;
  model: StructuralModel;
};
export type StructuralWorkspace = {
  model: StructuralModel;
  anchor: StructuralAnchor;
  authorityBasis: string;
  publicationVersion: number;
  draftRevision?: number;
  drafts: SavedStructuralDraft[];
};
export type StructuralPreview = {
  draftId: string;
  ready: boolean;
  commitEnabled: boolean;
  requiresExplicitConfirmation: boolean;
  publicationVersion: number;
  proposedPublicationVersion: number;
  previewId: string;
  previewHash: string;
  changes: { kind: string; identity: string; before: unknown; after: unknown }[];
  conflicts: { code: string; message: string }[];
  publicationBlockers?: { code: string; message: string }[];
  draftRevision?: number;
  proposedDraftRevision?: number;
  anchor: StructuralAnchor;
};
const fail = () => {
  throw Error("Canonical program structure could not be verified.");
};
const hash = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validDate = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
  civilOffset(value, 0) === value;
const nonnegative = (value: number) => Number.isSafeInteger(value) && value >= 0;
export const civilOffset = (date: string, days: number) =>
  new Date(Date.parse(date + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
const validModel = (model: StructuralModel, programId: string) =>
  model?.modelVersion === 2 &&
  model.programKey === programId &&
  typeof model.timezone === "string" &&
  Array.isArray(model.cycles) &&
  Array.isArray(model.instances) &&
  Array.isArray(model.relativeDays) &&
  Array.isArray(model.tracks) &&
  Array.isArray(model.contributions) &&
  model.contributions.length === 0 &&
  new Set(model.cycles.map((c) => c.key)).size === model.cycles.length &&
  model.cycles.every(
    (c) =>
      !!c.key &&
      ["macro", "meso", "micro"].includes(c.kind) &&
      Number.isSafeInteger(c.durationDays) &&
      c.durationDays > 0,
  ) &&
  new Set(model.instances.map((i) => i.key)).size === model.instances.length &&
  model.instances.every(
    (i) =>
      !!i.key &&
      model.cycles.some((c) => c.key === i.cycleKey) &&
      Number.isSafeInteger(i.startRelativeDay) &&
      i.startRelativeDay > 0 &&
      Number.isSafeInteger(i.endRelativeDayExclusive) &&
      i.endRelativeDayExclusive > i.startRelativeDay &&
      i.endRelativeDayExclusive <= 3651,
  );
export const inspectStructuralWorkspace = (value: StructuralWorkspace, programId: string) => {
  if (
    !value ||
    !validModel(value.model, programId) ||
    !validDate(value.anchor?.startLocalDate) ||
    !(value.anchor.endLocalDate === null || validDate(value.anchor.endLocalDate)) ||
    value.anchor.timezone !== value.model.timezone ||
    !hash(value.authorityBasis) ||
    !nonnegative(value.publicationVersion) ||
    (value.publicationVersion === 0 && !nonnegative(value.draftRevision ?? -1)) ||
    !Array.isArray(value.drafts) ||
    new Set(value.drafts.map((d) => d.draftId)).size !== value.drafts.length ||
    value.drafts.some(
      (d) =>
        !d.draftId ||
        !hash(d.draftHash) ||
        !hash(d.expectedAuthorityBasis) ||
        !nonnegative(d.expectedPublicationVersion) ||
        !validDate(d.effectiveLocalDate) ||
        !validModel(d.model, programId),
    )
  )
    fail();
  return value;
};
export const draftIsCurrent = (workspace: StructuralWorkspace, draft: SavedStructuralDraft) =>
  workspace.publicationVersion === draft.expectedPublicationVersion &&
  workspace.authorityBasis === draft.expectedAuthorityBasis;
export const inspectStructuralPreview = (
  preview: StructuralPreview,
  workspace: StructuralWorkspace,
  draft: SavedStructuralDraft,
) => {
  if (
    !preview ||
    preview.draftId !== draft.draftId ||
    !draftIsCurrent(workspace, draft) ||
    preview.publicationVersion !== workspace.publicationVersion ||
    preview.proposedPublicationVersion !==
      (workspace.publicationVersion ? workspace.publicationVersion + 1 : 0) ||
    (workspace.publicationVersion === 0 &&
      (preview.draftRevision !== workspace.draftRevision ||
        preview.proposedDraftRevision !== (workspace.draftRevision ?? 0) + 1)) ||
    !hash(preview.previewHash) ||
    preview.previewId !== "structure-preview:" + preview.previewHash ||
    preview.requiresExplicitConfirmation !== true ||
    typeof preview.commitEnabled !== "boolean" ||
    !Array.isArray(preview.changes) ||
    !Array.isArray(preview.conflicts) ||
    preview.commitEnabled !== (preview.ready === true && preview.conflicts.length === 0) ||
    !validDate(preview.anchor?.startLocalDate) ||
    (workspace.publicationVersion === 0 && !Array.isArray(preview.publicationBlockers))
  )
    fail();
  return preview;
};
export const sourceAnchor = (workspace: StructuralWorkspace, draft: SavedStructuralDraft) => {
  const startLocalDate =
    draft.expectedPublicationVersion === 0
      ? draft.effectiveLocalDate
      : workspace.anchor.startLocalDate;
  const last = Math.max(0, ...draft.model.instances.map((i) => i.endRelativeDayExclusive - 1));
  return {
    ...workspace.anchor,
    startLocalDate,
    timezone: draft.model.timezone,
    endLocalDate: last ? civilOffset(startLocalDate, last - 1) : null,
  };
};
export const microcycles = (model: StructuralModel) =>
  model.instances
    .filter((i) => model.cycles.some((c) => c.key === i.cycleKey && c.kind === "micro"))
    .sort((a, b) => a.startRelativeDay - b.startRelativeDay);
export const mesocycles = (model: StructuralModel) =>
  model.instances
    .filter((i) => model.cycles.some((c) => c.key === i.cycleKey && c.kind === "meso"))
    .sort((a, b) => a.startRelativeDay - b.startRelativeDay);
export const instanceName = (model: StructuralModel, instance: CycleInstance) => {
  const definition = model.cycles.find((c) => c.key === instance.cycleKey);
  const objective = definition?.objectives?.find(
    (v): v is string => typeof v === "string" && !!v.trim(),
  );
  return (
    objective ??
    (definition?.kind === "macro"
      ? "Macrocycle " + instance.ordinal
      : definition?.kind === "meso"
        ? "Mesocycle " + instance.ordinal
        : "Cycle " + instance.ordinal)
  );
};
export const instanceDates = (anchor: StructuralAnchor, instance: CycleInstance) => ({
  start: civilOffset(anchor.startLocalDate, instance.startRelativeDay - 1),
  end: civilOffset(anchor.startLocalDate, instance.endRelativeDayExclusive - 2),
});
export const futureBoundaries = (workspace: StructuralWorkspace, today: string) =>
  [
    ...microcycles(workspace.model).map((i) => instanceDates(workspace.anchor, i).start),
    ...(workspace.anchor.endLocalDate ? [civilOffset(workspace.anchor.endLocalDate, 1)] : []),
  ].filter((date) => date > today);
export const programTrackForLocal = (model: StructuralModel, localKey?: string) => {
  const binding = model.planning?.trackPhaseBindings?.find(
    (b) => localKey && b.trackKeys.includes(localKey),
  );
  return model.planning?.trainingTracks?.find((t) => t.key === binding?.trainingTrackKey);
};
export const trackIdentity = (model: StructuralModel, localKey?: string) =>
  localKey ? (programTrackForLocal(model, localKey)?.key ?? localKey) : "unassigned";
export const trackDisplayName = (model: StructuralModel, localKey?: string) =>
  programTrackForLocal(model, localKey)?.name ??
  model.tracks.find((t) => t.key === localKey)?.name ??
  localKey ??
  "Unassigned";
export const sourceDays = (model: StructuralModel, instance: CycleInstance) =>
  Array.from({ length: instance.endRelativeDayExclusive - instance.startRelativeDay }, (_, n) => {
    const index = n + 1;
    const day = model.relativeDays.find(
      (d) => d.cycleKey === instance.cycleKey && d.dayIndex === index,
    );
    const sessions = (day?.prescriptions ?? []).flatMap((p) => {
      if (
        p.type !== "workout" ||
        (p.binding?.activeOrdinals && !p.binding.activeOrdinals.includes(instance.ordinal))
      )
        return [];
      const track = p.binding && model.tracks.find((t) => t.key === p.binding?.trackKey);
      const ruleKey =
        p.binding?.variants?.find((v) => v.ordinals.includes(instance.ordinal))?.ruleKey ??
        p.binding?.ruleKey;
      const prescription = p.binding
        ? track?.prescriptionRules?.find((r) => r.key === ruleKey)?.snapshot
        : p.prescription;
      if (!prescription) fail();
      return [
        {
          key: p.key,
          track: trackDisplayName(model, track?.key),
          trackKey: track?.key,
          ruleKey,
          prescription: prescription!,
        },
      ];
    });
    return {
      index,
      kind: day?.kind ?? "unplanned",
      protectedRest: day?.protectedRest === true,
      sessions,
    };
  });
export const workspacePath = (
  programId: string,
  selection: {
    view?: string;
    phase?: string;
    cycle?: string;
    draft?: string;
    day?: string;
    session?: string;
  } = {},
) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(selection)) if (value) query.set(key, value);
  return "/programs/" + encodeURIComponent(programId) + (query.size ? "?" + query : "");
};
