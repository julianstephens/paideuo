import { Stack, Text } from "@chakra-ui/react";

import {
  categoryLabels,
  type GoogleHealthDay,
  type GoogleHealthReading,
  readingTime,
  sourceLabel,
  syncLabels,
} from "./googleHealthRecovery";

const amount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const minutes = (value: number) => amount.format(value) + " min";

const Reading = ({ reading }: { reading: GoogleHealthReading }) => {
  const {
    category,
    value,
    coverage,
    stageMinutes,
    intervalMinutes,
    startedAt,
    startOffsetSeconds,
  } = reading;
  const details =
    category === "sleep"
      ? value == null
        ? `${minutes(intervalMinutes!)} sleep interval`
        : `${minutes(value)} asleep`
      : category === "restingHeartRate"
        ? `${value} BPM`
        : category === "hrv"
          ? `${amount.format(value!)} ms RMSSD`
          : `${value} kg`;
  return (
    <Stack gap="0">
      <Text fontSize="sm">
        {category === "weightImport" ? "Weight" : categoryLabels[category]} · {details}
      </Text>
      <Text fontSize="xs" color="fg.muted">
        {sourceLabel(reading)}
        {startedAt &&
          ` · ${readingTime({ ...reading, measuredAt: startedAt, offsetSeconds: startOffsetSeconds })}–${readingTime(reading)}`}
        {category === "weightImport" && ` · ${readingTime(reading)}`}
        {coverage === "interval_only" && " · Stage data unavailable"}
        {coverage === "partial" && " · Partial stage coverage"}
      </Text>
      {!!Object.keys(stageMinutes ?? {}).length && (
        <Text fontSize="xs" color="fg.muted">
          {Object.entries(stageMinutes ?? {})
            .map(([type, duration]) => `${type.toLowerCase()} ${minutes(duration)}`)
            .join(" · ")}
        </Text>
      )}
    </Stack>
  );
};

export const GoogleHealthReadings = ({
  day,
  showStatus = false,
  showWeight = true,
}: {
  day: GoogleHealthDay;
  showStatus?: boolean;
  showWeight?: boolean;
}) => {
  const readings = [...day.readings, ...(showWeight && day.weight ? [day.weight] : [])];
  return (
    <>
      {readings.map((reading) => (
        <Reading key={reading.id} reading={reading} />
      ))}
      {showStatus &&
        Object.entries(day.availability).map(
          ([key, state]) =>
            state !== "available" &&
            state !== "paused" &&
            (showWeight || key !== "weightImport") && (
              <Text key={key} fontSize="xs" color="fg.muted">
                {categoryLabels[key as keyof typeof categoryLabels]} ·{" "}
                {syncLabels[state] ?? "Unavailable"}
              </Text>
            ),
        )}
    </>
  );
};
