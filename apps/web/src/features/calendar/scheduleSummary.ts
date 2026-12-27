import type { CalendarSession, ScheduleCard } from "./scheduling";
import { isRestSession } from "./schedulePlanning.ts";

export const scheduleSummary = <T extends CalendarSession | ScheduleCard>(
  sessions: T[],
  month?: string,
) => {
  const visible = sessions.filter((s) => !month || s.scheduledDate.slice(0, 7) === month);
  const rest = isRestSession;
  return {
    sessions: visible,
    plannedCount: visible.filter((s) => s.status === "planned" && !rest(s)).length,
    restCount: new Set(visible.filter(rest).map((s) => s.scheduledDate)).size,
    moved: visible.filter((s) => s.manuallyMoved),
  };
};
