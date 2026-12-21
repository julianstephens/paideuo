import type { ScheduleAnchor } from "./nativeProgramModel.ts";
import { workoutOrdinals } from "./trackAuthoringModel.ts";
import type { TrackDraft, TrackWorkout } from "./trackAuthoringModel.ts";
import type { V2PlanRead } from "./v2PlanModel.ts";

export type MatrixColumn = {
  key: string;
  ordinal: number;
  start: string;
  end: string;
  mesocycle: string | null;
  macrocycle: string | null;
  mesocycleInstance: { key: string; ordinal: number } | null;
  macrocycleInstance: { key: string; ordinal: number } | null;
};
export type MatrixGroup = {
  key: string | null;
  name: string;
  rows: { key: string; title: string; dayIndex: number; assigned: boolean; ordinals: number[] }[];
};
type Instance = {
  key: string;
  cycleKey: string;
  parentKey?: string;
  ordinal: number;
  startRelativeDay: number;
  endRelativeDayExclusive: number;
};
const dayMs = 86400000;
const invalid = (): never => {
  throw Error("The saved cycle instances do not match the program dates or hierarchy.");
};

/** Read-only projection of audited repeat rules; never creates placements or executions. */
export const buildProgramMatrix = (plan: V2PlanRead, anchor: ScheduleAnchor) => {
  if (!plan.matrixSource) return null;
  const { instances, draft } = plan.matrixSource;
  const micro = plan.cycles.find((c) => c.kind === "micro");
  const start = Date.parse(anchor.startLocalDate + "T00:00:00Z");
  const days = (Date.parse(anchor.endLocalDate + "T00:00:00Z") - start) / dayMs + 1;
  if (
    !micro ||
    anchor.programId !== plan.programId ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > 3650 ||
    !Array.isArray(instances)
  )
    return invalid();
  const byKey = new Map<string, Instance>();
  for (const raw of instances) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
    const i = raw as Instance;
    const def = plan.cycles.find((c) => c.key === i.cycleKey);
    if (
      typeof i.key !== "string" ||
      !i.key ||
      byKey.has(i.key) ||
      !def ||
      !Number.isSafeInteger(i.ordinal) ||
      i.ordinal < 1 ||
      !Number.isSafeInteger(i.startRelativeDay) ||
      i.startRelativeDay < 1 ||
      !Number.isSafeInteger(i.endRelativeDayExclusive) ||
      i.endRelativeDayExclusive > days + 1 ||
      i.endRelativeDayExclusive - i.startRelativeDay !== def.durationDays ||
      (i.parentKey != null && typeof i.parentKey !== "string")
    )
      return invalid();
    byKey.set(i.key, i);
  }
  const list = [...byKey.values()];
  if (new Set(list.map((i) => JSON.stringify([i.cycleKey, i.ordinal]))).size !== list.length)
    return invalid();
  for (const i of list) {
    const def = plan.cycles.find((c) => c.key === i.cycleKey)!;
    const parent = i.parentKey ? byKey.get(i.parentKey) : undefined;
    const parentDef = parent && plan.cycles.find((c) => c.key === parent.cycleKey);
    if (def.parentKey) {
      if (
        !parent ||
        parent.cycleKey !== def.parentKey ||
        !parentDef ||
        !(
          (def.kind === "micro" && parentDef.kind === "meso") ||
          (def.kind === "meso" && parentDef.kind === "macro")
        ) ||
        parent.startRelativeDay > i.startRelativeDay ||
        parent.endRelativeDayExclusive < i.endRelativeDayExclusive
      )
        return invalid();
    } else if (i.parentKey != null) return invalid();
  }
  const repeats = list
    .filter((i) => i.cycleKey === micro.key)
    .sort((a, b) => a.startRelativeDay - b.startRelativeDay);
  if (
    !repeats.length ||
    repeats.length > 520 ||
    repeats.length * micro.durationDays !== days ||
    repeats.some((i, n) => i.ordinal !== n + 1 || i.startRelativeDay !== n * micro.durationDays + 1)
  )
    return invalid();
  // Each enclosing phase is exactly covered by its children. Avoid merging
  // adjacent instances of the same definition into a single visual phase.
  for (const i of list.filter((i) => i.cycleKey !== micro.key)) {
    const kids = list
      .filter((child) => child.parentKey === i.key)
      .sort((a, b) => a.startRelativeDay - b.startRelativeDay);
    if (
      !kids.length ||
      kids[0].startRelativeDay !== i.startRelativeDay ||
      kids[kids.length - 1].endRelativeDayExclusive !== i.endRelativeDayExclusive ||
      kids.some(
        (child, n) => n > 0 && kids[n - 1].endRelativeDayExclusive !== child.startRelativeDay,
      )
    )
      return invalid();
  }
  // Each enclosing phase must be represented and used by a real repeat.
  const used = new Set<string>();
  const civil = (relativeDay: number) =>
    new Date(start + (relativeDay - 1) * dayMs).toISOString().slice(0, 10);
  const columns: MatrixColumn[] = repeats.map((i) => {
    const meso = i.parentKey ? byKey.get(i.parentKey) : undefined;
    const macro = meso?.parentKey ? byKey.get(meso.parentKey) : undefined;
    for (const instance of [i, meso, macro]) if (instance) used.add(instance.key);
    return {
      key: i.key,
      ordinal: i.ordinal,
      start: civil(i.startRelativeDay),
      end: civil(i.endRelativeDayExclusive - 1),
      mesocycle: meso?.cycleKey ?? null,
      macrocycle: macro?.cycleKey ?? null,
      mesocycleInstance: meso ? { key: meso.key, ordinal: meso.ordinal } : null,
      macrocycleInstance: macro ? { key: macro.key, ordinal: macro.ordinal } : null,
    };
  });
  if (used.size !== list.length || plan.cycles.some((c) => !list.some((i) => i.cycleKey === c.key)))
    return invalid();
  if (
    draft.tracks.some((t) =>
      t.repeatAssignments?.some((r) => r.ordinals.some((n) => n > columns.length)),
    )
  )
    return invalid();
  return {
    columns,
    daysPerCycle: micro.durationDays,
    ...matrixAssignments(draft.tracks, draft.workouts, columns.length),
  };
};

// Also used by the unsaved editor projection, without touching persisted dates.
export const matrixAssignments = (
  tracks: TrackDraft[],
  workouts: TrackWorkout[],
  count: number,
) => {
  const assigned = new Set(tracks.flatMap((t) => t.workoutKeys));
  const groups: MatrixGroup[] = tracks.map((t) => ({
    key: t.key,
    name: t.name || "Untitled track",
    rows: workouts
      .filter((w) => t.workoutKeys.includes(w.key))
      .map((w) => ({
        key: w.key,
        title: w.title,
        dayIndex: w.dayIndex,
        assigned: true,
        ordinals: workoutOrdinals(t, w.key, count),
      })),
  }));
  const unassigned = workouts.filter((w) => !assigned.has(w.key));
  if (unassigned.length)
    groups.push({
      key: null,
      name: "Unassigned workouts",
      rows: unassigned.map((w) => ({
        key: w.key,
        title: w.title,
        dayIndex: w.dayIndex,
        assigned: false,
        ordinals: [],
      })),
    });
  const counts = Array<number>(count).fill(0);
  for (const group of groups)
    for (const row of group.rows) for (const ordinal of row.ordinals) counts[ordinal - 1]++;
  return {
    groups,
    assignedPerCycle: assigned.size,
    counts,
    totalAssignments: counts.reduce((a, b) => a + b, 0),
    unassignedPerCycle: unassigned.length,
  };
};

export const matrixWindow = (count: number, offset: number, size = 8) => {
  const start = Math.min(Math.max(0, offset), Math.max(0, count - 1));
  return { start, end: Math.min(count, start + size) };
};
