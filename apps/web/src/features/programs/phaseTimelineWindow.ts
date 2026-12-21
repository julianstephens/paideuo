// Size to the actual workspace container (including open navigation), not the
// viewport. Keep the label column readable without forcing a horizontal scroll.
export const timelineWindow = (width: number, count: number, offset: number) => {
  const available = width > 0 ? Math.floor(width) : 320;
  const labelWidth = Math.min(
    300,
    Math.max(112, Math.round(available * 0.2)),
    Math.floor(available * 0.55),
  );
  const pageSize = Math.max(1, Math.min(8, Math.floor((available - labelWidth) / 94)));
  const start = Math.max(0, Math.min(offset, Math.max(0, count - 1)));
  const end = Math.min(count, start + pageSize);
  return { labelWidth, pageSize, start, end };
};
const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
export const timelineDate = (date: string) => dateFormat.format(new Date(date + "T00:00:00Z"));
