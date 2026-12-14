import type { CalendarSession } from "./scheduling";

export const scheduleSummary = (sessions: CalendarSession[], month?: string) => {
  const visible = sessions.filter((s) => !month || s.scheduledDate.slice(0, 7) === month);
  const rest = (s: CalendarSession) => s.status === "rest" || s.prescription.sessionType === "rest";
  return {
    sessions: visible,
    plannedCount: visible.filter((s) => s.status === "planned" && !rest(s)).length,
    restCount: new Set(visible.filter(rest).map((s) => s.scheduledDate)).size,
    moved: visible.filter((s) => s.manuallyMoved),
  };
};
