import { inspectTrackDraft } from "./trackAuthoringModel.ts";
import type { TrackDraft, TrackWorkout } from "./trackAuthoringModel.ts";
import { inspectWorkouts } from "./workoutAuthoringModel.ts";
import type { DraftWorkout } from "./workoutAuthoringModel.ts";

export type V2PlanCycle = {
  key: string;
  kind: string;
  durationDays: number;
  position?: number;
  parentKey?: string;
};

export type V2PlanContribution = {
  identity: string;
  trackKey: string;
  plannedLocalDate: string | null;
  title: string;
};

export type V2PlanRead = {
  programId: string;
  revisionCount: number;
  stateHash: string;
  cycles: V2PlanCycle[];
  tracks: string[];
  protectedDays: { cycleKey: string; dayIndex: number }[];
  relativeDays: {
    cycleKey: string;
    dayIndex: number;
    kind: "training" | "mixed" | "rest";
    protectedRest: boolean;
  }[];
  relativeDaysEditable: boolean;
  workoutsEditable: boolean;
  tracksEditable: boolean;
  trackDraft: { tracks: TrackDraft[]; workouts: TrackWorkout[] };
  workoutDays: { dayIndex: number; kind: "training" | "mixed"; workouts: DraftWorkout[] }[];
  contributions: V2PlanContribution[];
  executable: false;
  hierarchyEditable: boolean;
  matrixSource?: { instances: unknown; draft: { tracks: TrackDraft[]; workouts: TrackWorkout[] } };
};

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Malformed V2 planning response.");
  }
  return value as Record<string, unknown>;
};
const items = (value: unknown) => {
  if (!Array.isArray(value)) throw new Error("Missing V2 planning collection.");
  return value.map(object);
};
const string = (value: unknown) => {
  if (typeof value !== "string" || !value) throw new Error("Invalid V2 planning field.");
  return value;
};
const integer = (value: unknown) => {
  if (!Number.isSafeInteger(value)) throw new Error("Invalid V2 planning integer.");
  return value as number;
};
const date = (value: unknown) => {
  if (value == null || value === "") return null;
  const result = string(value);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(result) ||
    !Number.isFinite(Date.parse(result + "T00:00:00Z")) ||
    new Date(result + "T00:00:00Z").toISOString().slice(0, 10) !== result
  ) {
    throw new Error("Invalid V2 planned civil date.");
  }
  return result;
};

/** Only authoring data. This must never feed the V1 calendar execution cache. */
export const inspectV2PlanState = (value: unknown, programId: string): V2PlanRead => {
  const data = object(value);
  if (
    data.schemaVersion !== 2 ||
    data.kind !== "v2_program_revision_state" ||
    data.programId !== programId ||
    data.importable !== false ||
    data.executionEnabled !== false ||
    data.completionEnabled !== false ||
    data.offlineSyncAuthority !== "unverified"
  ) {
    throw new Error("V2 planning response has unverified identity or authority.");
  }
  const stateHash = string(data.stateHash);
  if (!/^[a-f0-9]{64}$/.test(stateHash)) throw new Error("Invalid V2 state hash.");
  const revisionCount = integer(data.revisionCount);
  if (revisionCount < 1 || items(data.receipts).length !== revisionCount - 1) {
    throw new Error("Incomplete V2 revision history.");
  }
  const model = object(data.model);
  if (model.modelVersion !== 2 || model.programKey !== programId) {
    throw new Error("V2 source graph belongs to a different program.");
  }
  const cycles = items(model.cycles).map((cycle) => {
    const durationDays = integer(cycle.durationDays);
    if (durationDays < 1) throw new Error("Invalid V2 cycle length.");
    return {
      key: string(cycle.key),
      kind: string(cycle.kind),
      durationDays,
      ...(cycle.position == null ? {} : { position: integer(cycle.position) }),
      ...(cycle.parentKey == null ? {} : { parentKey: string(cycle.parentKey) }),
    };
  });
  const cycleKeys = new Set(cycles.map((c) => c.key));
  if (cycles.length !== cycleKeys.size) throw new Error("Duplicate V2 cycle.");
  const tracks = items(model.tracks).map((t) => string(t.key));
  if (tracks.length !== new Set(tracks).size) throw new Error("Duplicate V2 track.");
  const rawDays = items(model.relativeDays);
  const relativeDays: V2PlanRead["relativeDays"] = rawDays.map((d) => {
    const cycleKey = string(d.cycleKey),
      dayIndex = integer(d.dayIndex),
      kind = d.kind;
    const cycle = cycles.find((c) => c.key === cycleKey);
    if (
      !cycle ||
      dayIndex < 1 ||
      dayIndex > cycle.durationDays ||
      !(kind === "training" || kind === "rest" || kind === "mixed") ||
      (d.protectedRest === true && kind !== "rest")
    ) {
      throw new Error(
        d.protectedRest === true
          ? "Protected rest day references an invalid cycle."
          : "Relative day references an invalid cycle.",
      );
    }
    return { cycleKey, dayIndex, kind, protectedRest: d.protectedRest === true };
  });
  if (new Set(relativeDays.map((d) => d.cycleKey + ":" + d.dayIndex)).size !== relativeDays.length)
    throw new Error("Duplicate relative day.");
  const protectedDays = relativeDays
    .filter((d) => d.protectedRest)
    .map(({ cycleKey, dayIndex }) => ({ cycleKey, dayIndex }));
  const contributions = items(model.contributions).map((c) => {
    const trackKey = string(c.trackKey);
    if (!tracks.includes(trackKey)) throw new Error("Contribution references an unknown track.");
    const identity = `${trackKey}:${string(c.ruleKey)}:${integer(c.ordinal)}`;
    const snapshot = c.prescriptionSnapshot == null ? {} : object(c.prescriptionSnapshot);
    return {
      identity,
      trackKey,
      plannedLocalDate: date(c.plannedLocalDate),
      title: typeof snapshot.title === "string" ? snapshot.title : string(c.ruleKey),
    };
  });
  if (contributions.length !== new Set(contributions.map((c) => c.identity)).size) {
    throw new Error("Duplicate V2 contribution.");
  }
  const micro = cycles.filter((c) => c.kind === "micro");
  const workoutsEditable =
    data.workoutsEditable === true &&
    micro.length === 1 &&
    (tracks.length === 0 || data.tracksEditable === true) &&
    contributions.length === 0 &&
    rawDays.every((d) => d.cycleKey === micro[0].key && d.recoveryAssignment == null);
  const workoutDays: V2PlanRead["workoutDays"] = workoutsEditable
    ? rawDays
        .flatMap((d): V2PlanRead["workoutDays"] => {
          const workouts = inspectWorkouts(
            items(d.prescriptions ?? []).map(({ binding: _binding, ...w }) => w),
          );
          if ((d.kind !== "training" && d.kind !== "mixed") || d.protectedRest === true) {
            if (workouts.length) throw Error("Rest days cannot contain workout intentions.");
            return [];
          }
          return [{ dayIndex: integer(d.dayIndex), kind: d.kind, workouts }];
        })
        .sort((a, b) => a.dayIndex - b.dayIndex)
    : [];
  if (
    new Set(workoutDays.flatMap((d) => d.workouts.map((p) => p.key))).size !==
    workoutDays.reduce((n, d) => n + d.workouts.length, 0)
  )
    throw Error("Duplicate workout identity.");
  const tracksEditable =
    data.tracksEditable === true && micro.length === 1 && contributions.length === 0;
  const trackDraft = tracksEditable
    ? inspectTrackDraft(model.tracks, model.relativeDays, micro[0].key)
    : { tracks: [], workouts: [] };
  // Only the audited shared-pattern authoring subset can supply assignment counts.
  // Older graphs or materialized contributions must not be interpreted as intentions.
  const matrixSource =
    micro.length === 1 &&
    contributions.length === 0 &&
    cycles.every((c) => ["micro", "meso", "macro"].includes(c.kind)) &&
    (data.hierarchyEditable === true ||
      data.relativeDaysEditable === true ||
      data.workoutsEditable === true ||
      data.tracksEditable === true) &&
    (tracksEditable || tracks.length === 0)
      ? {
          instances: model.instances,
          draft: tracksEditable
            ? trackDraft
            : inspectTrackDraft(model.tracks, model.relativeDays, micro[0].key),
        }
      : undefined;
  return {
    matrixSource,
    tracksEditable,
    trackDraft,
    workoutsEditable: workoutsEditable && workoutDays.length > 0,
    workoutDays,
    programId,
    revisionCount,
    stateHash,
    cycles,
    tracks,
    protectedDays,
    relativeDays,
    relativeDaysEditable:
      data.relativeDaysEditable === true &&
      cycles.filter((c) => c.kind === "micro").length === 1 &&
      tracks.length === 0 &&
      contributions.length === 0 &&
      rawDays.every(
        (d) =>
          cycles.find((c) => c.kind === "micro")?.key === d.cycleKey &&
          d.recoveryAssignment == null &&
          (d.prescriptions == null ||
            (Array.isArray(d.prescriptions) && d.prescriptions.length === 0)),
      ),
    contributions,
    executable: false,
    hierarchyEditable:
      data.hierarchyEditable === true &&
      revisionCount === 1 &&
      cycles.length === 1 &&
      cycles[0]?.kind === "micro" &&
      !cycles[0].parentKey &&
      tracks.length === 0 &&
      contributions.length === 0 &&
      Array.isArray(model.relativeDays) &&
      model.relativeDays.length === 0,
  };
};
