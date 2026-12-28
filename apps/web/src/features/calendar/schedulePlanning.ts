import {
  schedulePeriods,
  resolveTrainingPeriod,
  titleTrainingPeriod,
  trainingPeriodLabel,
  type SchedulePeriod,
} from "./trainingPeriod.ts";
import type { CalendarSession, ScheduleCard } from "./scheduling";
import type { PublishedWorkspace } from "../programs/PublishedProgramMatrix";
import {
  canAdjustPublishedOccurrence,
  publishedCivilToday,
  type PublishedWorkout,
} from "../programs/v2PublishedPlanModel.ts";
import type { ProgramStatus } from "../programs/programs";

export type ScheduleView = "week" | "month" | "agenda";
export const scheduleView = (value: string | null): ScheduleView =>
  value === "month" || value === "agenda" ? value : "week";

type SessionDisplay = CalendarSession | ScheduleCard;
const displayPrescription = (session: SessionDisplay) =>
  "prescription" in session ? session.prescription : session;
export const isRestSession = (session: SessionDisplay) =>
  session.status === "rest" || displayPrescription(session).sessionType === "rest";

export const schedulePeriod = (session: SessionDisplay): SchedulePeriod => {
  const { trainingPeriod, title } = displayPrescription(session);
  return resolveTrainingPeriod(trainingPeriod, title);
};

// Do not duplicate a title prefix on schedule cards.
export const schedulePeriodDetail = (session: SessionDisplay) => {
  const period = schedulePeriod(session);
  return period === "flexible" || titleTrainingPeriod(displayPrescription(session).title) === period
    ? null
    : trainingPeriodLabel(period);
};

// Stable source order within each period; untimed training and rest last.
export const orderDaySessions = <T extends SessionDisplay>(sessions: T[]) => {
  const rank = (session: SessionDisplay) =>
    isRestSession(session)
      ? schedulePeriods.length
      : schedulePeriods.indexOf(schedulePeriod(session));
  return [...sessions].sort((a, b) => rank(a) - rank(b));
};

// The calendar projection already suppresses a composed workout's period
// when its sealed members disagree. The prefix fallback excludes composed titles.
export const daySessionGroups = <T extends SessionDisplay>(sessions: T[]) => {
  const rest = sessions.filter(isRestSession);
  const training = sessions.filter((s) => !isRestSession(s));
  return {
    rest,
    groups: schedulePeriods
      .map((period) => ({ period, sessions: training.filter((s) => schedulePeriod(s) === period) }))
      .filter((g) => g.sessions.length),
  };
};

export type ScheduleRuntime = {
  enabled: boolean;
  completedExecutionIds: string[];
  authorityVersion?: number;
  basisHash?: string;
};
export type ScheduleProgramContext = {
  programId: string;
  name: string;
  status?: ProgramStatus;
  workspace: PublishedWorkspace;
  workouts: PublishedWorkout[];
  runtime?: ScheduleRuntime;
};
export const cycleContextsOn = (contexts: ScheduleProgramContext[], date: string) =>
  contexts.flatMap((context) =>
    context.workspace.cycles.flatMap((cycle, index) => {
      const dayIndex = cycle.days.findIndex((day) => day.date === date);
      return dayIndex === -1
        ? []
        : [
            {
              context,
              cycle,
              cycleIndex: index + 1,
              dayIndex: dayIndex + 1,
              day: cycle.days[dayIndex],
            },
          ];
    }),
  );

export const protectedRestDates = (contexts: ScheduleProgramContext[]) =>
  new Set(
    contexts.flatMap((context) =>
      context.workspace.cycles.flatMap((cycle) =>
        cycle.days.filter((day) => day.protectedRest).map((day) => day.date),
      ),
    ),
  );

// Calendar status, exact sealed identity and matching date/timezone must all
// agree with the verified publication and enabled runtime before authoring.
export const scheduleAdjustment = (
  session: SessionDisplay,
  contexts: ScheduleProgramContext[],
  instant = new Date(),
) => {
  if (
    session.status !== "planned" ||
    isRestSession(session) ||
    !session.id.startsWith("v2-runtime:")
  )
    return undefined;
  const context = contexts.find((c) => c.programId === session.programId);
  const runtime = context?.runtime;
  if (
    !context ||
    !runtime?.enabled ||
    !runtime.authorityVersion ||
    !runtime.basisHash ||
    (context.status !== "active" && context.status !== "draft")
  )
    return undefined;
  const workout = context.workouts.find((w) => "v2-runtime:" + w.executionId === session.id);
  const today = publishedCivilToday(context.workspace.anchor.timezone, instant);
  if (
    !workout ||
    !today ||
    !workout.members.length ||
    workout.plannedLocalDate !== session.scheduledDate ||
    workout.timezone !== session.timezone ||
    session.revision !== "v2-runtime:" + context.programId + ":" + workout.snapshotHash ||
    !canAdjustPublishedOccurrence(workout, {
      canAdjust: true,
      readOnly: false,
      enabled: runtime.enabled,
      completed: new Set(runtime.completedExecutionIds),
      today,
    })
  )
    return undefined;
  return { context, runtime, workout, today };
};

// Program insertion is offered only on a verified, open program's civil day.
// A future source contribution must exist; backend preview remains authoritative.
export const scheduleInsertionOptions = (
  contexts: ScheduleProgramContext[],
  date: string,
  instant = new Date(),
) =>
  cycleContextsOn(contexts, date).flatMap(({ context, day }) => {
    const runtime = context.runtime;
    const today = publishedCivilToday(context.workspace.anchor.timezone, instant);
    if (
      !runtime?.enabled ||
      !runtime.authorityVersion ||
      !runtime.basisHash ||
      !today ||
      date < today ||
      day.protectedRest ||
      (context.status !== "active" && context.status !== "draft") ||
      !context.workouts.some(
        (workout) =>
          workout.members.length &&
          workout.plannedLocalDate >= today &&
          !runtime.completedExecutionIds.includes(workout.executionId),
      )
    )
      return [];
    return [{ context, today }];
  });
