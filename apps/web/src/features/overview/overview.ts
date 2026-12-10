import type { AnnualProgram } from "../annual-plan/annualPlan";
import type { CalendarSession } from "../calendar/scheduling";
import type { ProgramSummary } from "../programs/programs";
import type { ReviewSummary } from "../reviews/reviews";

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

export function selectCurrentBlock(
  programs: ProgramSummary[],
  annual: AnnualProgram[],
  today: string,
): CurrentBlock | null {
  const activeIds = new Set(programs.filter(p => p.status === "active" && p.scheduled).map(p => p.id));
  const choices = annual.flatMap(program => !activeIds.has(program.id) ? [] :
    program.blocks.filter(block => block.start <= today && today <= block.end)
      .map(block => ({ program, block })));
  choices.sort((a, b) => b.block.start.localeCompare(a.block.start) ||
    a.program.name.localeCompare(b.program.name));
  const selected = choices[0];
  if (!selected) return null;
  const week = selected.block.weeks.find(w => w.start <= today && today <= w.end);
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
}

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

export function summarizeWeek(
  sessions: CalendarSession[],
  start: string,
  end: string,
  today: string,
): WeekStats {
  const week = sessions.filter(session => start <= session.scheduledDate &&
    session.scheduledDate <= end);
  const rest = week.filter(session => session.status === "rest" ||
    session.prescription.sessionType === "rest");
  const workouts = week.filter(session => !rest.includes(session));
  const required = workouts.filter(session => !session.prescription.optional);
  const completed = required.filter(session => session.status === "completed").length;
  const skipped = required.filter(session => session.status === "skipped").length;
  const overdue = required.filter(session =>
    session.status === "planned" && session.scheduledDate < today).length;
  const upcoming = required.filter(session =>
    session.status === "planned" && session.scheduledDate >= today).length;
  const resolved = completed + skipped + overdue;
  const withDuration = workouts.filter(session => session.prescription.plannedDurationMin != null);
  return {
    required: required.length, completed, skipped, overdue, upcoming,
    optionalCompleted: workouts.filter(session =>
      !!session.prescription.optional && session.status === "completed").length,
    restDays: new Set(rest.map(session => session.scheduledDate)).size,
    resolvedAdherence: resolved > 0 ? completed / resolved : null,
    plannedMinutes: withDuration.reduce(
      (sum, session) => sum + (session.prescription.plannedDurationMin ?? 0), 0),
    specifiedDurations: withDuration.length,
    plannedWorkouts: workouts.length,
  };
}

/** Return the next explicit recovery date, ignoring past rest days. */
export function nextRestDay(sessions: CalendarSession[], today: string): string | null {
  return sessions
    .filter(session => session.scheduledDate >= today &&
      (session.status === "rest" || session.prescription.sessionType === "rest"))
    .map(session => session.scheduledDate)
    .sort()[0] ?? null;
}

export type PlanningDecision = {
  key: string;
  title: string;
  detail: string;
  to: string;
  kind: "overdue" | "moved" | "revisions" | "review";
  date: string;
};

export function planningDecisions(
  sessions: CalendarSession[],
  reviews: ReviewSummary[],
  today: string,
  programId: string | null,
  pendingRevisions: boolean,
): PlanningDecision[] {
  const decisions: PlanningDecision[] = [];
  const sessionLink = (session: CalendarSession) =>
    "/schedule?" + new URLSearchParams({ date: session.scheduledDate, session: session.id });
  for (const session of sessions) {
    if (session.status === "rest" || session.prescription.sessionType === "rest") continue;
    if (session.status === "planned" && session.scheduledDate < today &&
        !session.prescription.optional) {
      decisions.push({
        key: "overdue-" + session.id, kind: "overdue", date: session.scheduledDate,
        title: session.prescription.title, detail: "Past-due session needs review",
        to: sessionLink(session),
      });
    } else if (session.manuallyMoved && session.status === "planned") {
      decisions.push({
        key: "moved-" + session.id, kind: "moved", date: session.scheduledDate,
        title: session.prescription.title, detail: "Manually moved · inspect schedule",
        to: sessionLink(session),
      });
    }
  }
  if (programId && pendingRevisions) {
    decisions.push({
      key: "revisions-" + programId, kind: "revisions", date: today,
      title: "Program schedule revisions", detail: "Changes awaiting schedule review",
      to: "/programs/" + encodeURIComponent(programId),
    });
  }
  for (const review of reviews) {
    if (!programId || review.updated || !review.window ||
        review.window.end >= today) continue;
    decisions.push({
      key: "review-" + review.weekId, kind: "review", date: review.window.end,
      title: review.label || "Weekly review",
      detail: "Completed week awaiting review",
      to: "/programs/" + encodeURIComponent(programId) +
        "/weekly-reviews/" + encodeURIComponent(review.weekId),
    });
  }
  const priority = { overdue: 0, revisions: 1, review: 2, moved: 3 };
  return decisions.sort((a, b) => priority[a.kind] - priority[b.kind] ||
    a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}
