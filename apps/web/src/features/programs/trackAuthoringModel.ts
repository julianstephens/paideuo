import { inspectWorkouts, sameWorkouts } from "./workoutAuthoringModel.ts";
import type { DraftWorkout } from "./workoutAuthoringModel.ts";
export type TrackDraft = {
  key: string;
  name: string;
  workoutKeys: string[];
  repeatAssignments?: { workoutKey: string; ordinals: number[] }[];
};
export type TrackWorkout = DraftWorkout & { dayIndex: number };
export type TrackCommand = {
  cycleKey: string;
  tracks: TrackDraft[];
  dayEdit?: { dayIndex: number; workouts: DraftWorkout[] };
};
export type TrackPreview = {
  programId: string;
  command: TrackCommand;
  previewHash: string;
  before: TrackDraft[];
  after: TrackDraft[];
  boundWorkouts: number;
  unboundWorkouts: number;
  repeatCount: number;
  beforeWorkouts?: DraftWorkout[];
  afterWorkouts?: DraftWorkout[];
};
const key = /^track-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw Error("Invalid programming track data.");
  return v as Record<string, unknown>;
};
const array = (v: unknown) => {
  if (!Array.isArray(v)) throw Error("Invalid programming track list.");
  return v.map(object);
};
export const sameTracks = (a: TrackDraft[], b: TrackDraft[]) =>
  JSON.stringify(a) === JSON.stringify(b);
export const normalizeTracks = (
  value: unknown,
  workouts: TrackWorkout[],
  repeatCount = 520,
): TrackDraft[] => {
  const list = array(value),
    known = new Set(workouts.map((w) => w.key));
  if (list.length > 24) throw Error("At most 24 tracks are supported.");
  const result = list
    .map((t) => {
      if (
        Object.keys(t).some(
          (k) => !["key", "name", "workoutKeys", "repeatAssignments"].includes(k),
        ) ||
        typeof t.key !== "string" ||
        !key.test(t.key) ||
        typeof t.name !== "string" ||
        !t.name.trim() ||
        t.name.trim().length > 100 ||
        !Array.isArray(t.workoutKeys) ||
        t.workoutKeys.some((k) => typeof k !== "string" || !known.has(k))
      )
        throw Error("Every track needs a distinct name.");
      const workoutKeys = [...(t.workoutKeys as string[])].sort();
      const repeatAssignments =
        t.repeatAssignments === undefined
          ? []
          : array(t.repeatAssignments)
              .map((r) => {
                if (
                  Object.keys(r).sort().join(",") !== "ordinals,workoutKey" ||
                  typeof r.workoutKey !== "string" ||
                  !workoutKeys.includes(r.workoutKey) ||
                  !Array.isArray(r.ordinals) ||
                  !r.ordinals.length ||
                  r.ordinals.some((n) => !Number.isSafeInteger(n) || n < 1 || n > repeatCount) ||
                  new Set(r.ordinals).size !== r.ordinals.length
                )
                  throw Error("Invalid workout repeat selection.");
                return {
                  workoutKey: r.workoutKey,
                  ordinals: [...(r.ordinals as number[])].sort((a, b) => a - b),
                };
              })
              .sort((a, b) => a.workoutKey.localeCompare(b.workoutKey));
      if (
        (t.repeatAssignments !== undefined && !repeatAssignments.length) ||
        new Set(repeatAssignments.map((r) => r.workoutKey)).size !== repeatAssignments.length
      )
        throw Error("Invalid workout repeat selection.");
      return {
        key: t.key,
        name: t.name.trim(),
        workoutKeys,
        ...(repeatAssignments.length ? { repeatAssignments } : {}),
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
  const assigned = result.flatMap((t) => t.workoutKeys);
  if (
    new Set(result.map((t) => t.key)).size !== result.length ||
    new Set(result.map((t) => t.name.toLowerCase())).size !== result.length ||
    new Set(assigned).size !== assigned.length
  )
    throw Error("Tracks and workout assignments must be unique.");
  return result;
};
export const inspectTrackDraft = (rawTracks: unknown, rawDays: unknown, cycleKey: string) => {
  const workouts: TrackWorkout[] = [],
    assigned = new Map<string, string>(),
    selected = new Map<string, unknown>();
  for (const day of array(rawDays)) {
    if (
      day.cycleKey !== cycleKey ||
      !Number.isSafeInteger(day.dayIndex) ||
      day.recoveryAssignment != null
    )
      throw Error("Unsupported track source.");
    const prescriptions = array(day.prescriptions ?? []);
    if (
      prescriptions.length &&
      (day.protectedRest === true || !["training", "mixed"].includes(String(day.kind)))
    )
      throw Error("Workout on a rest day.");
    for (const p of prescriptions) {
      const { binding, ...intention } = p;
      const w = inspectWorkouts([intention])[0];
      if (binding != null) {
        const b = object(binding);
        if (
          Object.keys(b).some((k) => !["ruleKey", "trackKey", "activeOrdinals"].includes(k)) ||
          b.ruleKey !== w.key ||
          typeof b.trackKey !== "string"
        )
          throw Error("Unsupported workout binding.");
        assigned.set(w.key, b.trackKey);
        if (Object.hasOwn(b, "activeOrdinals")) selected.set(w.key, b.activeOrdinals);
      }
      workouts.push({ ...w, dayIndex: day.dayIndex as number });
    }
  }
  if (new Set(workouts.map((w) => w.key)).size !== workouts.length)
    throw Error("Duplicate workout identity.");
  const raw = array(rawTracks);
  const tracks = normalizeTracks(
    raw.map((t) => {
      const workoutKeys = workouts.filter((w) => assigned.get(w.key) === t.key).map((w) => w.key);
      const repeatAssignments = workoutKeys
        .filter((key) => selected.has(key))
        .map((workoutKey) => ({ workoutKey, ordinals: selected.get(workoutKey) }));
      return {
        key: t.key,
        name: t.name,
        workoutKeys,
        ...(repeatAssignments.length ? { repeatAssignments } : {}),
      };
    }),
    workouts,
  );
  for (const t of tracks) {
    const r = raw.find((x) => x.key === t.key)!;
    const entries = workouts.filter((w) => t.workoutKeys.includes(w.key));
    const recurrence = object(r.recurrence),
      days = [...new Set(entries.map((w) => w.dayIndex))].sort((a, b) => a - b);
    const rules = array(r.prescriptionRules);
    if (
      r.temporalBasis !== "cycle_relative" ||
      r.scopeCycleKey !== cycleKey ||
      object(r.range).mode !== "inherit" ||
      recurrence.kind !== "each_cycle_instance" ||
      JSON.stringify(recurrence.dayIndices) !== JSON.stringify(days) ||
      rules.length !== entries.length ||
      entries.some((w) => {
        const rule = rules.find((x) => x.key === w.key);
        if (!rule) return true;
        const when = object(rule.when),
          snapshot = object(rule.snapshot);
        const ordinals = t.repeatAssignments?.find((r) => r.workoutKey === w.key)?.ordinals;
        return (
          rule.version !== 1 ||
          Object.keys(when).sort().join(",") !== (ordinals ? "dayIndex,ordinals" : "dayIndex") ||
          JSON.stringify(when.ordinals) !== JSON.stringify(ordinals) ||
          when.dayIndex !== w.dayIndex ||
          Object.keys(snapshot).sort().join(",") !== "notes,title" ||
          snapshot.title !== w.title ||
          snapshot.notes !== w.notes
        );
      })
    )
      throw Error("Track rules do not match the bound workouts.");
  }
  if ([...assigned.values()].some((k) => !tracks.some((t) => t.key === k)))
    throw Error("Workout references an unknown track.");
  return { tracks, workouts: workouts.sort((a, b) => a.dayIndex - b.dayIndex) };
};
export const inspectTrackPreview = (
  value: unknown,
  programId: string,
  command: TrackCommand,
  before: TrackDraft[],
  workouts: TrackWorkout[],
  expectedRepeats?: number,
): TrackPreview => {
  const p = object(value) as TrackPreview;
  const edited = command.dayEdit;
  const beforeDay = edited
    ? workouts
        .filter((w) => w.dayIndex === edited.dayIndex)
        .map(({ key, type, title, notes }) => ({ key, type, title, notes }))
    : undefined;
  const afterCatalog = edited
    ? [
        ...workouts.filter((w) => w.dayIndex !== edited.dayIndex),
        ...edited.workouts.map((w) => ({ ...w, dayIndex: edited.dayIndex })),
      ]
    : workouts;
  const bound = command.tracks.reduce((n, t) => n + t.workoutKeys.length, 0);
  if (
    p.programId !== programId ||
    p.command?.cycleKey !== command.cycleKey ||
    typeof p.previewHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(p.previewHash) ||
    !Number.isSafeInteger(p.repeatCount) ||
    p.repeatCount < 1 ||
    p.repeatCount > 520 ||
    (expectedRepeats !== undefined && p.repeatCount !== expectedRepeats) ||
    p.boundWorkouts !== bound ||
    p.unboundWorkouts !== afterCatalog.length - bound ||
    !sameTracks(normalizeTracks(p.command.tracks, afterCatalog, p.repeatCount), command.tracks) ||
    !sameTracks(normalizeTracks(p.before, workouts, p.repeatCount), before) ||
    !sameTracks(normalizeTracks(p.after, afterCatalog, p.repeatCount), command.tracks) ||
    (edited
      ? !p.command.dayEdit ||
        p.command.dayEdit.dayIndex !== edited.dayIndex ||
        !sameWorkouts(inspectWorkouts(p.command.dayEdit.workouts), edited.workouts) ||
        !sameWorkouts(inspectWorkouts(p.beforeWorkouts), beforeDay!) ||
        !sameWorkouts(inspectWorkouts(p.afterWorkouts), edited.workouts)
      : p.command.dayEdit !== undefined ||
        p.beforeWorkouts !== undefined ||
        p.afterWorkouts !== undefined) ||
    (!edited && sameTracks(before, command.tracks))
  )
    throw Error("The track preview does not match the reviewed draft.");
  return p;
};

// Shared matrix/track-editor helpers. An omitted selection means all repeats.
export const workoutOrdinals = (track: TrackDraft, key: string, count: number) =>
  track.repeatAssignments?.find((r) => r.workoutKey === key)?.ordinals ??
  Array.from({ length: count }, (_, i) => i + 1);
export const toggleWorkoutRepeat = (
  tracks: TrackDraft[],
  key: string,
  ordinal: number,
  count: number,
): TrackDraft[] => {
  if (!Number.isSafeInteger(ordinal) || ordinal < 1 || ordinal > count) return tracks;
  return tracks.map((t) => {
    if (!t.workoutKeys.includes(key)) return t;
    const current = workoutOrdinals(t, key, count);
    const next = current.includes(ordinal)
      ? current.filter((n) => n !== ordinal)
      : [...current, ordinal].sort((a, b) => a - b);
    if (!next.length) return t;
    const others = (t.repeatAssignments ?? []).filter((r) => r.workoutKey !== key);
    if (next.length !== count) others.push({ workoutKey: key, ordinals: next });
    const base = { key: t.key, name: t.name, workoutKeys: t.workoutKeys };
    return {
      ...base,
      ...(others.length
        ? { repeatAssignments: others.sort((a, b) => a.workoutKey.localeCompare(b.workoutKey)) }
        : {}),
    };
  });
};
export const moveWorkout = (tracks: TrackDraft[], key: string, next: string): TrackDraft[] => {
  const selection = tracks
    .flatMap((t) => t.repeatAssignments ?? [])
    .find((r) => r.workoutKey === key);
  return tracks.map((t) => {
    const workoutKeys = [
      ...t.workoutKeys.filter((k) => k !== key),
      ...(t.key === next ? [key] : []),
    ].sort();
    const others = (t.repeatAssignments ?? []).filter((r) => r.workoutKey !== key);
    if (t.key === next && selection) others.push(selection);
    const base = { key: t.key, name: t.name };
    return {
      ...base,
      workoutKeys,
      ...(others.length
        ? { repeatAssignments: others.sort((a, b) => a.workoutKey.localeCompare(b.workoutKey)) }
        : {}),
    };
  });
};
