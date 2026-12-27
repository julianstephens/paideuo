import type { AnnualProgram, AnnualV2Program } from "../annual-plan/annualPlan";
import type { CalendarSession, ScheduleCard } from "../calendar/scheduling";
import type { ProgramSummary } from "../programs/programs";
import { isRestSession, orderDaySessions } from "../calendar/schedulePlanning.ts";

// Publication geometry, rather than the legacy week/block partition, is
// authoritative for native runtime programs. An explicitly closed program is
// never treated as active merely because its runtime marker remains present.
export const selectCurrentNativeCycle = (
  programs: ProgramSummary[],
  annual: AnnualV2Program[],
  today: string,
) => {
  const active = new Set(
    programs
      .filter(
        (p) => p.nativeRuntime === true && p.status !== "completed" && p.status !== "archived",
      )
      .map((p) => p.id),
  );
  const choices = annual.flatMap((p) =>
    active.has(p.id)
      ? p.cycles
          .filter((c) => c.start <= today && today <= c.end)
          .map((cycle) => ({ program: p, cycle }))
      : [],
  );
  choices.sort(
    (a, b) =>
      b.cycle.start.localeCompare(a.cycle.start) || a.program.id.localeCompare(b.program.id),
  );
  const selected = choices[0];
  if (!selected) return null;
  const ordered = [...selected.program.cycles].sort((a, b) => a.start.localeCompare(b.start));
  return {
    ...selected,
    completeHorizon:
      ordered[0]?.start === selected.program.start && ordered.at(-1)?.end === selected.program.end,
    position: ordered.findIndex((c) => c.id === selected.cycle.id) + 1,
    total: ordered.length,
    day: Math.round((Date.parse(today) - Date.parse(selected.cycle.start)) / 86400000) + 1,
  };
};
// Calendar reads accept at most 42 inclusive civil days. Long microcycles
// must not silently truncate or substitute the calendar week.
export const cycleCalendarRanges = (start: string, end: string) => {
  const ranges: { start: string; end: string }[] = [];
  const day = 86400000;
  for (let cursor = Date.parse(start); cursor <= Date.parse(end); cursor += 42 * day)
    ranges.push({
      start: new Date(cursor).toISOString().slice(0, 10),
      end: new Date(Math.min(cursor + 41 * day, Date.parse(end))).toISOString().slice(0, 10),
    });
  return ranges;
};
// Reuse the already loaded overview span. Only request missing civil dates;
// every gap is still bounded by the existing 42-day calendar contract.
export const uncoveredCycleRanges = (
  start: string,
  end: string,
  coveredStart: string,
  coveredEnd: string,
) => {
  const shift = (date: string, days: number) =>
    new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
  if (end < coveredStart || start > coveredEnd) return cycleCalendarRanges(start, end);
  return [
    ...cycleCalendarRanges(start, shift(coveredStart, -1)),
    ...cycleCalendarRanges(shift(coveredEnd, 1), end),
  ];
};
type OverviewSession = CalendarSession | ScheduleCard;
const display = (session: OverviewSession) =>
  "prescription" in session ? session.prescription : session;

export type CurrentBlock = {
  programId: string;
  programName: string;
  blockId: string;
  blockName: string;
  objective: string;
  weekId: string | null;
  weekLabel: string | null;
  weekPosition: number | null;
  totalWeeks: number;
  start: string;
  end: string;
};

export const selectCurrentBlock = (
  programs: ProgramSummary[],
  annual: AnnualProgram[],
  today: string,
): CurrentBlock | null => {
  const activeIds = new Set(
    programs.filter((p) => p.status === "active" && p.scheduled).map((p) => p.id),
  );
  const choices = annual.flatMap((program) =>
    !activeIds.has(program.id)
      ? []
      : program.blocks
          .filter((block) => block.start <= today && today <= block.end)
          .map((block) => ({ program, block })),
  );
  choices.sort(
    (a, b) =>
      b.block.start.localeCompare(a.block.start) || a.program.name.localeCompare(b.program.name),
  );
  const selected = choices[0];
  if (!selected) return null;
  const week = selected.block.weeks.find((w) => w.start <= today && today <= w.end);
  return {
    programId: selected.program.id,
    programName: selected.program.name,
    blockId: selected.block.id,
    blockName: selected.block.name,
    objective: selected.block.objective,
    weekId: week?.id ?? null,
    weekLabel: week?.label || null,
    weekPosition: week?.position ?? null,
    totalWeeks: selected.block.durationWeeks,
    start: selected.block.start,
    end: selected.block.end,
  };
};

export type WeekStats = {
  required: number;
  completed: number;
  skipped: number;
  overdue: number;
  upcoming: number;
  optionalCompleted: number;
  restDays: number;
  resolvedAdherence: number | null;
  plannedMinutes: number;
  specifiedDurations: number;
  plannedWorkouts: number;
};

export const summarizeWeek = (
  sessions: OverviewSession[],
  start: string,
  end: string,
  today: string,
  explicitRestDates: string[] = [],
): WeekStats => {
  const week = sessions.filter(
    (session) => start <= session.scheduledDate && session.scheduledDate <= end,
  );
  const rest = week.filter(isRestSession);
  const workouts = week.filter((session) => !isRestSession(session));
  const required = workouts.filter((session) => !display(session).optional);
  const completed = required.filter((session) => session.status === "completed").length;
  const skipped = required.filter((session) => session.status === "skipped").length;
  const overdue = required.filter(
    (session) => session.status === "planned" && session.scheduledDate < today,
  ).length;
  const upcoming = required.filter(
    (session) => session.status === "planned" && session.scheduledDate >= today,
  ).length;
  const resolved = completed + skipped + overdue;
  const withDuration = workouts.filter((session) => display(session).plannedDurationMin != null);
  return {
    required: required.length,
    completed,
    skipped,
    overdue,
    upcoming,
    optionalCompleted: workouts.filter(
      (session) => !!display(session).optional && session.status === "completed",
    ).length,
    restDays: new Set([
      ...rest.map((session) => session.scheduledDate),
      ...explicitRestDates.filter((date) => date >= start && date <= end),
    ]).size,
    resolvedAdherence: resolved > 0 ? completed / resolved : null,
    plannedMinutes: withDuration.reduce(
      (sum, session) => sum + (display(session).plannedDurationMin ?? 0),
      0,
    ),
    specifiedDurations: withDuration.length,
    plannedWorkouts: workouts.length,
  };
};

/** Return the next explicit recovery date, ignoring past rest days. */
export const nextRestDay = (
  sessions: OverviewSession[],
  today: string,
  explicitRestDates: string[] = [],
): string | null =>
  [...sessions.filter(isRestSession).map((session) => session.scheduledDate), ...explicitRestDates]
    .filter((date) => date >= today)
    .sort()[0] ?? null;

// Keep the same explicit AM/PM order as Schedule, independently of API order.
// A flexible session is not assigned a time based on its title or position.
export const upcomingSessions = <T extends OverviewSession>(
  sessions: T[],
  today: string,
  limit = 5,
) => {
  const days = new Map<string, T[]>();
  for (const session of sessions) {
    if (session.scheduledDate < today || !["planned", "rest"].includes(session.status)) continue;
    const day = days.get(session.scheduledDate) ?? [];
    day.push(session);
    days.set(session.scheduledDate, day);
  }
  return [...days.keys()]
    .sort()
    .flatMap((date) => orderDaySessions(days.get(date)!))
    .slice(0, limit);
};
