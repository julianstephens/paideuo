export const schedulePeriods = ["am", "midday", "pm", "flexible"] as const;
export type SchedulePeriod = (typeof schedulePeriods)[number];

export const titleTrainingPeriod = (title?: unknown): SchedulePeriod => {
  if (typeof title !== "string" || title.includes(" / ")) return "flexible";
  const prefix = /^\s*(am|midday|pm)\s*(?:·|:|[-–—])\s*\S/i.exec(title)?.[1]?.toLowerCase();
  return prefix === "am" || prefix === "midday" || prefix === "pm" ? prefix : "flexible";
};

export const resolveTrainingPeriod = (period?: unknown, title?: unknown): SchedulePeriod =>
  period === "am" || period === "midday" || period === "pm" ? period : titleTrainingPeriod(title);

export const trainingPeriodLabel = (period: SchedulePeriod) =>
  period === "flexible" ? "Flexible" : period === "midday" ? "Midday" : period.toUpperCase();
