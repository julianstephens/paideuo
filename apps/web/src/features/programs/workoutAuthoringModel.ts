export type DraftWorkout = { key: string; type: "workout"; title: string; notes: string };
export type WorkoutCommand = { cycleKey: string; dayIndex: number; workouts: DraftWorkout[] };
export type WorkoutPreview = {
  programId: string;
  command: WorkoutCommand;
  previewHash: string;
  before: DraftWorkout[];
  after: DraftWorkout[];
  repeatCount: number;
  firstDate: string;
  lastDate: string;
};
const key = /^session-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const sameWorkouts = (a: DraftWorkout[], b: DraftWorkout[]) =>
  a.length === b.length &&
  a.every(
    (p, i) =>
      p.key === b[i].key &&
      p.type === b[i].type &&
      p.title === b[i].title &&
      p.notes === b[i].notes,
  );
export const inspectWorkouts = (value: unknown): DraftWorkout[] => {
  if (!Array.isArray(value) || value.length > 12) throw Error("Invalid draft workouts.");
  const result = value.map((p: unknown) => {
    if (!p || typeof p !== "object" || Array.isArray(p)) throw Error("Invalid draft workout.");
    const r = p as DraftWorkout;
    if (
      Object.keys(r).sort().join(",") !== "key,notes,title,type" ||
      typeof r.key !== "string" ||
      !key.test(r.key) ||
      r.type !== "workout" ||
      typeof r.title !== "string" ||
      !r.title ||
      r.title.length > 100 ||
      r.title.trim() !== r.title ||
      typeof r.notes !== "string" ||
      r.notes.length > 1000 ||
      r.notes.trim() !== r.notes
    )
      throw Error("Invalid draft workout.");
    return { key: r.key, type: r.type, title: r.title, notes: r.notes };
  });
  if (new Set(result.map((p) => p.key)).size !== result.length)
    throw Error("Duplicate draft workout.");
  return result;
};
export const normalizedWorkouts = (list: DraftWorkout[]) =>
  inspectWorkouts(list.map((p) => ({ ...p, title: p.title.trim(), notes: p.notes.trim() })));
const civilDate = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v + "T00:00:00Z")) &&
  new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
export const inspectWorkoutPreview = (
  value: unknown,
  programId: string,
  command: WorkoutCommand,
  before: DraftWorkout[],
): WorkoutPreview => {
  if (!value || typeof value !== "object") throw Error("Invalid workout preview.");
  const p = value as WorkoutPreview;
  if (
    p.programId !== programId ||
    p.command?.cycleKey !== command.cycleKey ||
    p.command?.dayIndex !== command.dayIndex ||
    typeof p.previewHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(p.previewHash) ||
    !Number.isSafeInteger(p.repeatCount) ||
    p.repeatCount < 1 ||
    p.repeatCount > 520 ||
    !civilDate(p.firstDate) ||
    !civilDate(p.lastDate) ||
    p.lastDate < p.firstDate ||
    !sameWorkouts(inspectWorkouts(p.command.workouts), command.workouts) ||
    !sameWorkouts(inspectWorkouts(p.before), before) ||
    !sameWorkouts(inspectWorkouts(p.after), command.workouts) ||
    sameWorkouts(before, command.workouts)
  )
    throw Error("The workout preview does not match the reviewed draft.");
  return p;
};
