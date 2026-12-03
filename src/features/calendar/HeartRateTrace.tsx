import { Box, Button, NativeSelect, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import { FormField, Notice } from "../../components/ui";
import { apiRequest, errorMessage } from "../../lib/api/request";
import {
  componentSections,
  defaultHeartRateSource,
  heartRateTrace,
  recordingSections,
  sectionHeartRates,
  sameRecordingBasis,
  summarizeHeartRate,
  type ComponentRangeState,
  type HeartRatePoint,
  type HeartRateRecording,
} from "./heart-rate-trace";
import { HeartRateRangeEditor, type RangeAction } from "./HeartRateRangeEditor";
import type { WorkoutTiming } from "./WorkoutTimer";

const elapsedTime = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
};

const sourceName = ({ source }: HeartRateRecording["series"][number]) =>
  [
    source.app,
    source.device,
    source.platform === "HEALTH_CONNECT" ? "Health Connect" : source.platform,
  ]
    .filter(Boolean)
    .join(" · ") ||
  source.id ||
  "Unknown source";

const statsText = (stats: NonNullable<ReturnType<typeof summarizeHeartRate>>) =>
  `Average ${Math.round(stats.average)} BPM · Peak ${stats.peak} BPM · ${stats.count} ${stats.count === 1 ? "sample" : "samples"}`;

const SavedHeartRateTrace = ({
  recording,
  timing,
  rangesEndpoint,
  rangesKey,
}: {
  recording: HeartRateRecording;
  timing?: WorkoutTiming;
  rangesEndpoint: string;
  rangesKey: readonly string[];
}) => {
  const client = useQueryClient();
  const [selected, setSelected] = useState(() => defaultHeartRateSource(recording.series));
  const [editing, setEditing] = useState(false);
  const rangeQuery = useQuery({
    queryKey: rangesKey,
    queryFn: ({ signal }) =>
      apiRequest<ComponentRangeState>(rangesEndpoint, "GET", undefined, signal),
    retry: false,
  });
  const save = useMutation({
    mutationFn: (action: RangeAction) =>
      apiRequest<ComponentRangeState>(rangesEndpoint, "PATCH", action),
    onSuccess: async (result) => {
      await client.cancelQueries({ queryKey: rangesKey });
      client.setQueryData(rangesKey, result);
      setEditing(false);
    },
  });
  const rangeState = rangeQuery.data;
  const current =
    rangeState &&
    rangeState.current &&
    !recording.stale &&
    sameRecordingBasis(rangeState.basis, recording);
  const source = recording.series[selected];
  const { startedAt, stoppedAt } = recording;
  const timerSections = recordingSections(recording, timing);
  const sections =
    current && rangeState.saved && !rangeState.saved.stale
      ? componentSections(rangeState)
      : timerSections;
  const seed =
    rangeState?.saved && !rangeState.saved.stale
      ? rangeState.saved.ranges
      : timerSections.flatMap((section) =>
          section.target.kind === "component" && section.stoppedAt > section.startedAt
            ? [
                {
                  componentKey: section.target.key,
                  startOffsetMs: section.startedAt - startedAt,
                  endOffsetMs: section.stoppedAt - startedAt,
                },
              ]
            : [],
        );
  const saveError = save.isError
    ? errorMessage(save.error, "Unable to update the component ranges.")
    : null;
  const points = useMemo(
    () => heartRateTrace(source.samples, startedAt, stoppedAt),
    [source.samples, startedAt, stoppedAt],
  );
  const stats = summarizeHeartRate(source.samples, startedAt, stoppedAt);
  const sectionStats = sectionHeartRates(source.samples, sections);
  const markers = new Map<number, string[]>();
  for (const section of sections) {
    for (const [time, action] of [
      [section.startedAt, "Start"],
      [section.stoppedAt, "End"],
    ] as const) {
      const labels = markers.get(time) ?? [];
      labels.push(`${action} · ${section.label}`);
      markers.set(time, labels);
    }
  }
  return (
    <Stack gap="3" minW="0" w="full">
      {recording.series.length > 1 ? (
        <FormField>
          Heart-rate source
          <NativeSelect.Root size="sm">
            <NativeSelect.Field
              value={selected}
              onChange={(event) => setSelected(Number(event.target.value))}
            >
              {recording.series.map((item, index) => (
                <option key={index} value={index}>
                  {sourceName(item)} ({item.samples.length} samples)
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        </FormField>
      ) : (
        <Text overflowWrap="anywhere">{sourceName(source)}</Text>
      )}
      {stats && <Text>{statsText(stats)}</Text>}
      {source.samples.length > 0 && (
        <Text>
          Observed {new Date(source.samples[0][0]).toLocaleString()} to{" "}
          {new Date(source.samples[source.samples.length - 1][0]).toLocaleString()}
        </Text>
      )}
      <Box h="64" w="full" minW="0">
        <LineChart
          data={points}
          responsive
          width="100%"
          height="100%"
          aria-label="Heart rate over workout time"
        >
          <CartesianGrid vertical={false} stroke="var(--chakra-colors-border-muted)" />
          <XAxis
            type="number"
            dataKey="elapsed"
            domain={[0, stoppedAt - startedAt]}
            tickFormatter={elapsedTime}
            minTickGap={24}
            allowDataOverflow
          />
          <YAxis width={58} unit=" BPM" domain={["auto", "auto"]} />
          {[...markers].map(([time, labels]) => (
            <ReferenceLine
              key={time}
              x={time - startedAt}
              stroke="var(--chakra-colors-fg-muted)"
              strokeDasharray="4 3"
              shape={({ x1, x2, y1, y2, stroke, strokeDasharray }) => (
                <g>
                  <title>{labels.join(" · ")}</title>
                  <line
                    x1={x1}
                    x2={x2}
                    y1={y1}
                    y2={y2}
                    stroke={stroke}
                    strokeDasharray={strokeDasharray}
                  />
                  <line x1={x1} x2={x2} y1={y1} y2={y2} stroke="transparent" strokeWidth={10} />
                </g>
              )}
            />
          ))}
          <Tooltip
            content={({ active, payload }) => {
              const point = payload[0]?.payload as HeartRatePoint | undefined;
              if (!active || point?.bpm == null) return null;
              const time = startedAt + point.elapsed;
              const section = sections.find(
                (item) => time >= item.startedAt && time < item.stoppedAt,
              );
              return (
                <Stack gap="1" bg="bg.panel" borderWidth="1px" borderRadius="md" p="2">
                  {section && <Text>{section.label}</Text>}
                  <Text>
                    {point.bpm} BPM · {elapsedTime(point.elapsed)} elapsed
                  </Text>
                  <Text>{new Date(time).toLocaleString()}</Text>
                </Stack>
              );
            }}
          />
          <Line
            type="linear"
            dataKey="bpm"
            name="Heart rate"
            stroke="var(--chakra-colors-teal-fg)"
            strokeWidth={2}
            dot={({ cx, cy, payload, key }) =>
              payload.isolated && typeof cx === "number" && typeof cy === "number" ? (
                <circle key={key} cx={cx} cy={cy} r={3} fill="var(--chakra-colors-teal-fg)" />
              ) : null
            }
            connectNulls={false}
            isAnimationActive={false}
          />
        </LineChart>
      </Box>
      {rangeQuery.isError && (
        <Stack align="start" gap="1">
          <Notice role="alert">Unable to load custom component ranges.</Notice>
          <Button size="sm" variant="outline" onClick={() => void rangeQuery.refetch()}>
            Retry component ranges
          </Button>
        </Stack>
      )}
      {rangeState?.saved?.stale && (
        <Notice>Saved component ranges belong to an earlier recording window.</Notice>
      )}
      {rangeState && !current && (
        <Text fontSize="sm" color="fg.muted">
          Sync heart rate again before editing component ranges.
        </Text>
      )}
      {current && !editing && rangeState.components.length > 0 && (
        <Button
          size="sm"
          variant="outline"
          alignSelf="start"
          disabled={save.isPending}
          onClick={() => {
            save.reset();
            setEditing(true);
          }}
        >
          Edit component ranges
        </Button>
      )}
      {editing && current && (
        <HeartRateRangeEditor
          state={rangeState}
          seed={seed.filter(({ componentKey }) =>
            rangeState.components.some(({ key }) => key === componentKey),
          )}
          pending={save.isPending}
          error={saveError}
          onSave={(action) => save.mutate(action)}
          onCancel={() => {
            save.reset();
            setEditing(false);
            void rangeQuery.refetch();
          }}
        />
      )}
      {!editing && rangeState?.saved && sameRecordingBasis(rangeState.basis, recording) && (
        <Button
          size="sm"
          variant="ghost"
          alignSelf="start"
          loading={save.isPending}
          onClick={() =>
            save.mutate({
              action: "reset",
              basis: rangeState.basis,
              revision: rangeState.saved!.revision,
            })
          }
        >
          {timing ? "Reset to timer ranges" : "Clear component ranges"}
        </Button>
      )}
      {!editing && saveError && (
        <Stack align="start" gap="1">
          <Notice role="alert">{saveError}</Notice>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              save.reset();
              void rangeQuery.refetch();
            }}
          >
            Reload component ranges
          </Button>
        </Stack>
      )}
      {sectionStats.length > 0 && (
        <Stack as="ul" gap="2" listStyleType="none" aria-label="Heart rate by workout section">
          {sectionStats.map(({ section, stats: sectionSummary, coverage }, index) => (
            <Box as="li" key={index} borderTopWidth="1px" pt="2">
              <Text fontWeight="semibold">{section.label}</Text>
              <Text color="fg.muted">
                {elapsedTime(section.startedAt - startedAt)}–
                {elapsedTime(section.stoppedAt - startedAt)}
                {" · "}
                {sectionSummary
                  ? `${statsText(sectionSummary)} · ${Math.floor(coverage * 100)}% coverage${coverage < 0.8 ? " (sparse)" : ""}`
                  : "No heart-rate samples"}
              </Text>
            </Box>
          ))}
        </Stack>
      )}
    </Stack>
  );
};

export const HeartRateTrace = ({
  queryKey,
  endpoint,
  rangesEndpoint,
  timing,
}: {
  queryKey: readonly string[];
  endpoint: string;
  rangesEndpoint: string;
  timing?: WorkoutTiming;
}) => {
  const recording = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiRequest<HeartRateRecording>(endpoint, "GET", undefined, signal),
    retry: false,
  });
  if (recording.isPending) return <Text role="status">Loading saved heart rate…</Text>;
  if (recording.isError) {
    const missing =
      recording.error instanceof ClientResponseError && recording.error.status === 404;
    return (
      <Stack align="start" gap="2">
        <Notice role="status">
          {missing
            ? "No heart-rate recording is saved."
            : "Unable to load the heart-rate recording."}
        </Notice>
        <Button
          size="sm"
          variant="outline"
          loading={recording.isFetching}
          onClick={() => void recording.refetch()}
        >
          Retry
        </Button>
      </Stack>
    );
  }
  if (recording.data.series.length === 0) return <Notice>No heart-rate samples are saved.</Notice>;
  return (
    <SavedHeartRateTrace
      key={recording.data.syncedAt}
      recording={recording.data}
      timing={timing}
      rangesEndpoint={rangesEndpoint}
      rangesKey={[...queryKey, "component-ranges"]}
    />
  );
};
