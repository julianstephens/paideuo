import { Flex, Text } from "@chakra-ui/react";
import { formatPlannedDuration } from "../prescriptions/format";
import type { CalendarSession } from "./scheduling";

export const CalendarDayTotals = ({
  sessions,
  compact = false,
}: {
  sessions: CalendarSession[];
  compact?: boolean;
}) => {
  const workouts = sessions.filter(({ status }) => status !== "rest");
  if (workouts.length === 0) return null;

  let minimum: number | null = null;
  let upperBound = 0;
  let hasRange = false;
  let prescribedCount = 0;
  let completedCount = 0;
  let measuredCount = 0;
  let completedMinutes = 0;

  for (const { status, prescription, completion } of workouts) {
    const { plannedDurationMin: min, plannedDurationMax: max } = prescription;
    if (min != null || max != null) {
      prescribedCount++;
      if (min != null) minimum = (minimum ?? 0) + min;
      upperBound += max ?? min ?? 0;
      hasRange ||= max != null && max !== min;
    }
    if (status === "completed") {
      completedCount++;
      if (completion?.actualDurationMin != null) {
        measuredCount++;
        completedMinutes += completion.actualDurationMin;
      }
    }
  }

  const prescribed = formatPlannedDuration(minimum, hasRange ? upperBound : null);
  const metrics = [
    {
      label: compact ? "Prescribed" : "Prescribed time",
      value: prescribed ?? "Unspecified",
      partial: prescribedCount > 0 && prescribedCount < workouts.length,
    },
    {
      label: compact ? "Logged time" : "Completed time",
      value: completedCount > 0 && measuredCount === 0 ? "Unlogged" : `${completedMinutes} min`,
      partial: measuredCount > 0 && measuredCount < completedCount,
    },
    { label: compact ? "Completed" : "Sessions completed", value: completedCount, partial: false },
  ];

  return (
    <Flex
      as="dl"
      aria-label="Daily workout totals"
      direction={compact ? "column" : "row"}
      wrap={compact ? undefined : "wrap"}
      gapX="4"
      gapY={compact ? "1" : "2"}
      px={compact ? "1.5" : "1"}
    >
      {metrics.map(({ label, value, partial }) => (
        <Flex
          key={label}
          direction={compact ? "row" : "column"}
          align={compact ? "baseline" : undefined}
          justify={compact ? "space-between" : undefined}
          wrap={compact ? "wrap" : undefined}
          gapX="1"
        >
          <Text as="dt" fontSize="xs" color="fg.muted">
            {label}
          </Text>
          <Text as="dd" fontSize={compact ? "xs" : "sm"} fontWeight="semibold" color="fg">
            {value}
            {partial && (
              <Text as="span" fontSize="xs" color="fg.muted" fontWeight="normal">
                {" (partial)"}
              </Text>
            )}
          </Text>
        </Flex>
      ))}
    </Flex>
  );
};
