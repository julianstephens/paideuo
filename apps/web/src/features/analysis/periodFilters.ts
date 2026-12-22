import { addDays, dateKey, monday } from "../calendar/dates.ts";

type ScheduledProgram = { id: string; status: string };
export const analysisPeriodParams = (
  shortcut: "current" | "recent",
  programs: ScheduledProgram[],
  selectedProgram: string | null,
  today: Date,
): Record<string, string | null> => {
  const common = { block: null, week: null, date: null, tab: null };
  if (shortcut === "current") {
    const program =
      programs.find((p) => p.id === selectedProgram && p.status === "active") ??
      programs.find((p) => p.status === "active") ??
      programs.find((p) => p.id === selectedProgram) ??
      programs[0];
    return {
      ...common,
      view: "block",
      period: "block",
      program: program?.id ?? null,
      start: null,
      end: null,
    };
  }
  return {
    ...common,
    view: "custom",
    period: "custom",
    program: programs.some((p) => p.id === selectedProgram) ? selectedProgram : null,
    start: dateKey(addDays(monday(today), -35)),
    end: dateKey(today),
  };
};
