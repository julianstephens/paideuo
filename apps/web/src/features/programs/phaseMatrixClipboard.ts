import { orderedTracks } from "./phaseTrackOrder.ts";
import type { PhasePattern, PhaseWorkout, PhaseTrack } from "./PhasePatternEditor";

export type MatrixCell = { row: number; day: number };
export type MatrixSelection = { anchor: MatrixCell; cells: MatrixCell[] };
type CopiedSession = Omit<PhaseWorkout, "key" | "type"> & { ordinals?: number[] };
export type MatrixClipboard = {
  cells: { row: number; day: number; sessions: CopiedSession[] }[];
  count: number;
};
export const cellEquals = (a: MatrixCell, b: MatrixCell) => a.row === b.row && a.day === b.day;

export const selectMatrixCell = (
  previous: MatrixSelection | undefined,
  cell: MatrixCell,
  shift: boolean,
  toggle: boolean,
): MatrixSelection => {
  if (shift && previous) {
    const anchor = previous.anchor;
    const cells: MatrixCell[] = [];
    for (let row = Math.min(anchor.row, cell.row); row <= Math.max(anchor.row, cell.row); row++)
      for (let day = Math.min(anchor.day, cell.day); day <= Math.max(anchor.day, cell.day); day++)
        cells.push({ row, day });
    return { anchor, cells };
  }
  if (toggle && previous)
    return {
      anchor: cell,
      cells: previous.cells.some((c) => cellEquals(c, cell))
        ? previous.cells.filter((c) => !cellEquals(c, cell))
        : [...previous.cells, cell],
    };
  return { anchor: cell, cells: [cell] };
};

export const matrixRows = (pattern: PhasePattern): PhaseTrack[] => [
  ...orderedTracks(pattern),
  {
    key: "",
    name: "Unassigned",
    workoutKeys: pattern.days.flatMap((d) =>
      d.workouts
        .filter((w) => !pattern.tracks.some((t) => t.workoutKeys.includes(w.key)))
        .map((w) => w.key),
    ),
  },
];

export const copyMatrixCells = (
  pattern: PhasePattern,
  selection: MatrixCell[],
): MatrixClipboard => {
  const rows = matrixRows(pattern);
  if (!selection.length) return { cells: [], count: 0 };
  const firstRow = Math.min(...selection.map((c) => c.row)),
    firstDay = Math.min(...selection.map((c) => c.day));
  const cells = selection.map((c) => {
    const track = rows[c.row];
    const sessions = (pattern.days.find((d) => d.dayIndex === c.day)?.workouts ?? [])
      .filter((w) => track?.workoutKeys.includes(w.key))
      .map(
        ({
          key,
          title,
          notes,
          sessionType,
          priority,
          durationMinutes,
          durationMaxMinutes,
          plannedIntensity,
          plannedRpeMin,
          plannedRpeMax,
          requiredMeasurements,
          components,
        }) => {
          const ordinals = track.repeatAssignments?.find((r) => r.workoutKey === key)?.ordinals;
          return {
            title,
            notes,
            ...(sessionType !== undefined ? { sessionType } : {}),
            ...(priority !== undefined ? { priority } : {}),
            ...(durationMinutes !== undefined ? { durationMinutes } : {}),
            ...(durationMaxMinutes !== undefined ? { durationMaxMinutes } : {}),
            ...(plannedIntensity !== undefined ? { plannedIntensity } : {}),
            ...(plannedRpeMin !== undefined ? { plannedRpeMin } : {}),
            ...(plannedRpeMax !== undefined ? { plannedRpeMax } : {}),
            ...(requiredMeasurements !== undefined
              ? { requiredMeasurements: [...requiredMeasurements] }
              : {}),
            ...(components !== undefined
              ? { components: components.map((c) => structuredClone(c)) }
              : {}),
            ...(ordinals ? { ordinals: [...ordinals] } : {}),
          };
        },
      );
    return { row: c.row - firstRow, day: c.day - firstDay, sessions };
  });
  return { cells, count: cells.reduce((sum, c) => sum + c.sessions.length, 0) };
};

// Copy intentions only: never reuse identities, overwrite existing sessions or
// change a rest-day classification. A multi-cell paste is all-or-nothing.
export const pasteMatrixCells = (
  pattern: PhasePattern,
  clipboard: MatrixClipboard,
  targets: MatrixCell[],
  duration: number,
  repeatCount: number,
  makeKey: () => string,
): { pattern: PhasePattern; count: number } => {
  if (!clipboard.count || !targets.length)
    throw Error("Copy sessions and select a destination first.");
  if (clipboard.cells.length > 1 && targets.length !== 1)
    throw Error("Select one starting cell to paste a range.");
  const rows = matrixRows(pattern);
  const placements = targets.flatMap((target) =>
    clipboard.cells
      .filter((c) => c.sessions.length)
      .map((c) => ({
        row: target.row + c.row,
        day: target.day + c.day,
        sessions: c.sessions,
      })),
  );
  const counts = new Map<number, number>();
  for (const p of placements) {
    if (!rows[p.row] || p.day < 1 || p.day > duration)
      throw Error("The copied range does not fit in this matrix.");
    const day = pattern.days.find((d) => d.dayIndex === p.day);
    if (day?.kind === "rest" || day?.protectedRest)
      throw Error("Cannot paste sessions onto rest days. Nothing was changed.");
    if (
      p.sessions.some(
        (s) => s.ordinals?.some((n) => n > repeatCount) || (s.ordinals && !rows[p.row].key),
      )
    )
      throw Error(
        "Repeat selections do not fit the destination. Choose a compatible training track and phase.",
      );
    const count = (counts.get(p.day) ?? day?.workouts.length ?? 0) + p.sessions.length;
    if (count > 12) throw Error("A day can contain at most 12 sessions. Nothing was changed.");
    counts.set(p.day, count);
  }
  const days = pattern.days.map((d) => ({ ...d, workouts: [...d.workouts] }));
  const tracks = pattern.tracks.map((t) => ({
    ...t,
    workoutKeys: [...t.workoutKeys],
    ...(t.repeatAssignments ? { repeatAssignments: [...t.repeatAssignments] } : {}),
  }));
  let count = 0;
  for (const p of placements) {
    let day = days.find((d) => d.dayIndex === p.day);
    if (!day) {
      day = { dayIndex: p.day, kind: "training", protectedRest: false, workouts: [] };
      days.push(day);
    }
    const track = tracks.find((t) => t.key === rows[p.row].key);
    for (const s of p.sessions) {
      const { ordinals, components, ...details } = s;
      const workout: PhaseWorkout = {
        key: makeKey(),
        type: "workout",
        ...details,
        ...(components !== undefined
          ? {
              components: components.map((c) => ({
                ...structuredClone(c),
                key: makeKey().replace(/^session-/, "component-"),
              })),
            }
          : {}),
      };
      day.workouts.push(workout);
      if (track) {
        track.workoutKeys.push(workout.key);
        if (ordinals)
          track.repeatAssignments = [
            ...(track.repeatAssignments ?? []),
            { workoutKey: workout.key, ordinals: [...ordinals] },
          ];
      }
      count++;
    }
  }
  return {
    pattern: { ...pattern, days: days.sort((a, b) => a.dayIndex - b.dayIndex), tracks },
    count,
  };
};
