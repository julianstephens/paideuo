import type { DayChoice, DayClassification } from "./relativeDayModel.ts";
import { choiceFor } from "./relativeDayModel.ts";
import type { TrackDraft, TrackWorkout } from "./trackAuthoringModel.ts";
import type { DraftWorkout } from "./workoutAuthoringModel.ts";

export const dayDate = (start: string | undefined, day: number): string | undefined =>
  start
    ? new Date(Date.parse(start + "T00:00:00Z") + (day - 1) * 86400000).toISOString().slice(0, 10)
    : undefined;

export const canvasDays = (
  duration: number,
  days: DayClassification[],
  workouts: TrackWorkout[],
  tracks: TrackDraft[],
  choices: Record<number, DayChoice>,
  selectedDay: number,
  local: DraftWorkout[] | undefined,
  ordinal?: number,
) => {
  return Array.from({ length: duration }, (_, i) => {
    const day = i + 1,
      kind = choices[day] ?? choiceFor(days.find((d) => d.dayIndex === day));
    const entries =
      day === selectedDay && local !== undefined
        ? local
        : workouts.filter((w) => w.dayIndex === day);
    return {
      day,
      kind,
      workouts: entries.map((w) => {
        const track = tracks.find((t) => t.workoutKeys.includes(w.key));
        const ordinals = track?.repeatAssignments?.find((r) => r.workoutKey === w.key)?.ordinals;
        return {
          ...w,
          track: track?.name,
          omitted: ordinal !== undefined && !!ordinals && !ordinals.includes(ordinal),
        };
      }),
    };
  });
};
export const canAuthorWorkout = (
  day: DayClassification | undefined,
  editable: boolean,
  patternDirty: boolean,
) =>
  editable &&
  !patternDirty &&
  !!day &&
  !day.protectedRest &&
  ["training", "mixed"].includes(day.kind);
export const dayPage = (day: number, pageSize: number) =>
  Math.floor((Math.max(1, day) - 1) / pageSize);
