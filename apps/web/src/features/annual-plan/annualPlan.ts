import { apiRequest } from "../../lib/api/request";
import { dateKey, monday, parseDate } from "../calendar/dates";

import { yearKey } from "./timeline";

export type Span = { start: string; end: string };
export type TrainingWeek = Span & {
  id: string;
  position: number;
  label: string;
  recovery: boolean;
};
export type AnnualBlock = Span & {
  id: string;
  name: string;
  objective: string;
  durationWeeks: number;
  weeks: TrainingWeek[];
};
export type AnnualProgram = Span & { id: string; name: string; blocks: AnnualBlock[] };
export type AnnualCycle = Span & {
  id: string;
  phaseId: string | null;
  phaseName: string;
  ordinal: number;
  dayCount: number;
  protectedRestDays: number;
  trackNames: string[];
  executionCount: number;
};
export type AnnualV2Program = Span & { id: string; name: string; cycles: AnnualCycle[] };
type AnnualPlan = {
  programs: AnnualProgram[];
  v2Programs?: AnnualV2Program[];
  workload: { start: string; minutes: number; missing: number }[];
};

export const getAnnualPlan = (year: number, hours: boolean, signal?: AbortSignal) =>
  apiRequest<AnnualPlan>(
    "/api/paideuo/annual-plan?" +
      new URLSearchParams({ year: yearKey(year), hours: String(hours) }),
    "GET",
    undefined,
    signal,
  );

export { yearKey, yearTimeline, plannedStructure } from "./timeline";
export const calendarWeekPath = (date: string) =>
  "/schedule?" + new URLSearchParams({ view: "week", date: dateKey(monday(parseDate(date)!)) });

// Programs arrive ordered by start date. A lane can be reused after its last program ends.
export const programLanes = (programs: AnnualProgram[]) => {
  const lanes: AnnualProgram[][] = [];
  for (const program of programs) {
    const lane = lanes.find((entries) => entries[entries.length - 1].end < program.start);
    if (lane) lane.push(program);
    else lanes.push([program]);
  }
  return lanes;
};
