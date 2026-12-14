import { addDays, dateKey } from "../calendar/dates.ts";
import type { Span, AnnualProgram } from "./annualPlan.ts";

export const yearKey = (year: number) => String(year).padStart(4, "0");

export const yearTimeline = (year: number, quarter = 0, month = 0) => {
  const first = yearKey(year) + "-01-01";
  const last = yearKey(year) + "-12-31";
  const start = new Date(first);
  const dayIndex = (date: string) => (Date.parse(date) - start.getTime()) / 86_400_000;

  const months = Array.from({ length: 12 }, (_, index) => {
    const date = new Date(start);
    date.setUTCMonth(index);
    const next = new Date(date);
    next.setUTCMonth(index + 1, 0);
    return { date, start: dateKey(date), end: dateKey(next) };
  });

  const weeks: Span[] = [];
  let cursor = start;
  while (dateKey(cursor) <= last) {
    // The first week may begin in December. Its visible span starts on January 1.
    const remaining = 6 - ((cursor.getUTCDay() + 6) % 7);
    const end = addDays(cursor, remaining);
    weeks.push({ start: dateKey(cursor), end: dateKey(end) > last ? last : dateKey(end) });
    if (dateKey(end) >= last) break;
    cursor = addDays(end, 1);
  }

  const visibleMonths = month
    ? months.slice(month - 1, month)
    : quarter
      ? months.slice((quarter - 1) * 3, quarter * 3)
      : months;
  const visibleStart = visibleMonths[0].start;
  const visibleEnd = visibleMonths[visibleMonths.length - 1].end;
  const offset = dayIndex(visibleStart);
  const columns = dayIndex(visibleEnd) - offset + 1;
  const visible = (span: Span) => span.start <= visibleEnd && span.end >= visibleStart;
  const place = (span: Span) =>
    `${Math.max(0, dayIndex(span.start) - offset) + 1} / ${Math.min(columns, dayIndex(span.end) - offset + 1) + 1}`;

  return { columns, place, visible, months: visibleMonths, weeks: weeks.filter(visible) };
};

/** Count distinct scheduled records intersecting the civil year, not visible zoom. */
export const plannedStructure = (programs: AnnualProgram[], year: number) => {
  const { visible } = yearTimeline(year);
  const blocks = programs.filter(visible).flatMap((p) => p.blocks.filter(visible));
  const weeks = blocks.flatMap((b) => b.weeks.filter(visible));
  return {
    blocks: new Set(blocks.map((b) => b.id)).size,
    weeks: new Set(weeks.map((w) => w.id)).size,
    recoveryWeeks: new Set(weeks.filter((w) => w.recovery).map((w) => w.id)).size,
  };
};
