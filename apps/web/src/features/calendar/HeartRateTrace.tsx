import { AerobicMeasurementResults } from "./AerobicMeasurementResults";
import { workOffsetSeconds, type AerobicLog, type AerobicSample } from "./aerobicMeasurements";
import type { PrescriptionComponent } from "../prescriptions/components";
import { Box, Button, Flex, NativeSelect, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import { Disclosure, FormField, Notice } from "../../components/ui";
import { apiRequest, errorMessage } from "../../lib/api/request";
import {
  componentSections,
  defaultHeartRateSource,
  nearestHeartRate,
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

const SavedHeartRateTrace = ({
  recording,
  timing,
  rangesEndpoint,
  rangesKey,
  logs,
  components,
}: {
  recording: HeartRateRecording;
  timing?: WorkoutTiming;
  rangesEndpoint: string;
  rangesKey: readonly string[];
  logs: AerobicLog[];
  components: PrescriptionComponent[];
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
  const sampleHeartRate = (key: string, sample: AerobicSample) => {
    if (recording.stale) return null;
    const component = components.find((item) => item.key === key);
    const section = timing?.sections.find(
      ({ target, startedAt: sectionStart }) =>
        target.kind === "component" &&
        target.key === key &&
        (sample.sectionStartedAt == null || sample.sectionStartedAt === sectionStart),
    );
    if (sample.sectionStartedAt != null && !section) return null;
    const range =
      current && !rangeState.saved?.stale
        ? rangeState.saved?.ranges.find(({ componentKey }) => componentKey === key)
        : undefined;
    const base = section?.startedAt ?? (range && startedAt + range.startOffsetMs);
    const limit = section?.stoppedAt ?? (range && startedAt + range.endOffsetMs);
    if (base == null || limit == null) return null;
    const time = base + (workOffsetSeconds(component) + sample.elapsedSeconds) * 1000;
    return time <= limit && time >= startedAt && time <= stoppedAt
      ? nearestHeartRate(source.samples, time)
      : null;
  };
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
      <AerobicMeasurementResults logs={logs} components={components} heartRate={sampleHeartRate} />
      {stats && (
        <Flex as="dl" gapX="6" gapY="2" wrap="wrap">
          {[
            { label: "Average", value: Math.round(stats.average) },
            { label: "Peak", value: stats.peak },
          ].map(({ label, value }) => (
            <Box key={label}>
              <Text as="dt" color="fg.muted">
                {label}
              </Text>
              <Text as="dd" fontSize="xl" fontWeight="semibold" lineHeight="short">
                {value}{" "}
                <Text as="span" fontSize="xs" color="fg.muted">
                  BPM
                </Text>
              </Text>
            </Box>
          ))}
        </Flex>
      )}
      {recording.series.length > 1 && (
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
      )}
      <Text fontSize="xs" color="fg.muted">
        BPM
      </Text>
      <Box
        h={{ base: "52", md: "64" }}
        w="full"
        minW="0"
        style={{ containerType: "inline-size", touchAction: "pan-y" }}
      >
        <LineChart
          data={points}
          responsive
          accessibilityLayer
          margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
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
            tickCount={5}
            minTickGap={16}
            tick={{ fill: "var(--chakra-colors-fg-muted)", fontSize: 12 }}
            axisLine={{ stroke: "var(--chakra-colors-border)" }}
            tickLine={false}
            allowDataOverflow
          />
          <YAxis
            width={34}
            tickCount={5}
            allowDecimals={false}
            domain={["auto", "auto"]}
            tick={{ fill: "var(--chakra-colors-fg-muted)", fontSize: 12 }}
            axisLine={false}
            tickLine={false}
          />
          {[...markers].map(([time, labels]) => (
            <ReferenceLine
              key={time}
              x={time - startedAt}
              stroke="var(--chakra-colors-fg-muted)"
              strokeDasharray="3 4"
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
                    opacity={0.5}
                  />
                  <line x1={x1} x2={x2} y1={y1} y2={y2} stroke="transparent" strokeWidth={10} />
                </g>
              )}
            />
          ))}
          <Tooltip
            isAnimationActive={false}
            cursor={{ stroke: "var(--chakra-colors-fg-muted)" }}
            content={({ active, payload }) => {
              const point = payload[0]?.payload as HeartRatePoint | undefined;
              if (!active || point?.bpm == null) return null;
              const time = startedAt + point.elapsed;
              const section = sections.find(
                (item) => time >= item.startedAt && time < item.stoppedAt,
              );
              return (
                <Stack
                  role="status"
                  gap="0.5"
                  bg="bg.panel"
                  borderWidth="1px"
                  borderRadius="md"
                  p="2"
                  fontSize="xs"
                  maxW="min(16rem, 85cqw)"
                  whiteSpace="normal"
                  overflowWrap="anywhere"
                >
                  <Text fontWeight="semibold">{point.bpm} BPM</Text>
                  <Text color="fg.muted">{elapsedTime(point.elapsed)} elapsed</Text>
                  {section && <Text>{section.label}</Text>}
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
      {(sectionStats.length > 0 ||
        rangeQuery.isError ||
        rangeState?.saved ||
        (rangeState && rangeState.components.length > 0)) && (
        <Disclosure label="By workout component">
          <Stack gap="3" minW="0">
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
                Editing component ranges requires a recording for the current time window.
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
              <Stack
                as="ul"
                gap="0"
                listStyleType="none"
                aria-label="Heart rate by workout section"
              >
                {sectionStats.map(({ section, stats: sectionSummary, coverage }, index) => (
                  <Box as="li" key={index} borderTopWidth="1px" py="2" overflowWrap="anywhere">
                    <Text fontWeight="semibold">{section.label}</Text>
                    <Flex gapX="3" gapY="1" wrap="wrap" color="fg.muted" fontSize="xs">
                      <Text>
                        {elapsedTime(section.startedAt - startedAt)}–
                        {elapsedTime(section.stoppedAt - startedAt)}
                      </Text>
                      {sectionSummary ? (
                        <>
                          <Text>Avg {Math.round(sectionSummary.average)} BPM</Text>
                          <Text>Peak {sectionSummary.peak} BPM</Text>
                          {coverage < 0.8 && (
                            <Text>Sparse coverage ({Math.floor(coverage * 100)}%)</Text>
                          )}
                        </>
                      ) : (
                        <Text>No heart-rate samples</Text>
                      )}
                    </Flex>
                  </Box>
                ))}
              </Stack>
            )}
          </Stack>
        </Disclosure>
      )}
    </Stack>
  );
};

export const HeartRateTrace = ({
  queryKey,
  endpoint,
  rangesEndpoint,
  timing,
  logs = [],
  components = [],
}: {
  queryKey: readonly string[];
  logs?: AerobicLog[];
  components?: PrescriptionComponent[];
  endpoint: string;
  rangesEndpoint: string;
  timing?: WorkoutTiming;
}) => {
  const recording = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiRequest<HeartRateRecording>(endpoint, "GET", undefined, signal),
    retry: false,
  });
  const log = <AerobicMeasurementResults logs={logs} components={components} />;
  if (recording.isPending)
    return (
      <>
        {log}
        <Text role="status">Loading saved heart rate…</Text>
      </>
    );
  if (recording.isError) {
    const missing =
      recording.error instanceof ClientResponseError && recording.error.status === 404;
    return (
      <Stack align="start" gap="2">
        {log}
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
  if (recording.data.series.length === 0)
    return (
      <>
        {log}
        <Notice>No heart-rate samples are saved.</Notice>
      </>
    );
  return (
    <SavedHeartRateTrace
      key={recording.data.syncedAt}
      recording={recording.data}
      logs={logs}
      components={components}
      timing={timing}
      rangesEndpoint={rangesEndpoint}
      rangesKey={[...queryKey, "component-ranges"]}
    />
  );
};
