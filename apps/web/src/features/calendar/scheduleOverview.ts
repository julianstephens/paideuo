import type { ScheduleCard, ScheduleOverview, SessionExecutionState } from "./scheduling";

// Display-only context, indexed from date-clipped, server-verified cycles.
export const overviewDayContexts = (overview: ScheduleOverview | undefined, date: string) =>
  (overview?.cycles ?? []).flatMap((cycle) =>
    cycle.days.filter((day) => day.date === date).map((day) => ({ cycle, day })),
  );

export const overviewRestDates = (overview: ScheduleOverview | undefined) =>
  new Set((overview?.restDays ?? []).map((day) => day.date));

export const updateScheduleCard = (
  card: ScheduleCard,
  state: SessionExecutionState,
): ScheduleCard => ({
  ...card,
  revision: state.revision,
  status: state.status,
  completedDate: state.completion?.completedDate ?? null,
  actualDurationMin: state.completion?.actualDurationMin ?? null,
  sessionRpe: state.completion?.sessionRpe ?? null,
  sessionLoad: state.sessionLoad,
  measurementState: state.measurementCompleteness?.state ?? null,
});

// Native authoring is never authorized by this predicate. It just bounds the
// expensive verified context reads to a deliberate day/detail/authoring entry.
export const adjustmentCandidate = (card: ScheduleCard, today: string) =>
  card.status === "planned" &&
  card.id.startsWith("v2-runtime:") &&
  !!card.programId &&
  card.scheduledDate >= today;
