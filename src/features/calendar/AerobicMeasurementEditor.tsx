import { useSession } from "../auth/session";
import { Button, Flex, Input, NativeSelect, Stack, Text } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Disclosure, FormField } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import type { PrescriptionComponent } from "../prescriptions/components";
import { SamplingProtocolFields } from "../prescriptions/SamplingProtocolFields";
import { samplingProtocolLabel } from "../prescriptions/samplingProtocols";
import {
  isCycling,
  sampleTime,
  samplingCues,
  talkLabels,
  workOffsetSeconds,
  type AerobicLog,
  type AerobicSample,
  type BenchmarkSetup,
  type TalkScore,
} from "./aerobicMeasurements";
import type { useWorkoutTimer } from "./WorkoutTimer";

const optionalNumber = (value: string) => (value === "" ? null : Number(value));

const Measure = ({
  label,
  value,
  change,
  min = 0,
  max,
  step = "any",
}: {
  label: string;
  value?: number | null;
  change: (value: number | null) => void;
  min?: number;
  max: number;
  step?: string;
}) => (
  <FormField flex="1 1 8rem">
    {label}
    <Input
      size="sm"
      type="number"
      inputMode="decimal"
      min={min}
      max={max}
      step={step}
      value={value ?? ""}
      onChange={(event) => change(optionalNumber(event.target.value))}
    />
  </FormField>
);

const Samples = ({
  log,
  change,
  seconds,
  sectionStartedAt,
}: {
  log: AerobicLog;
  change: (log: AerobicLog) => void;
  seconds: number | null;
  sectionStartedAt?: number;
}) => {
  const cycling = isCycling(log.protocol.kind);
  const intervals = log.protocol.kind === "cycling_4x4";
  const walkingIntervals = log.protocol.kind === "walking_intervals";
  const update = (index: number, patch: Partial<AerobicSample>) =>
    change({
      ...log,
      samples: log.samples.map((sample, position) =>
        position === index ? { ...sample, ...patch } : sample,
      ),
    });
  return (
    <Stack gap="2">
      {log.samples
        .map((sample, index) => ({ sample, index }))
        .reverse()
        .map(({ sample, index }) => (
          <Stack key={index} borderWidth="1px" borderRadius="md" p="2">
            <Flex gap="2" wrap="wrap">
              <Measure
                label="Elapsed seconds"
                value={sample.elapsedSeconds}
                max={21600}
                step="1"
                change={(elapsedSeconds) => update(index, { elapsedSeconds: elapsedSeconds ?? 0 })}
              />
              {(intervals || walkingIntervals || log.protocol.kind === "run_walk") && (
                <Measure
                  label={intervals || walkingIntervals ? "Interval" : "Jogging bout"}
                  value={sample.bout}
                  min={1}
                  max={intervals ? 4 : 360}
                  step="1"
                  change={(bout) =>
                    update(index, { bout: intervals || walkingIntervals ? (bout ?? 1) : bout })
                  }
                />
              )}
              {walkingIntervals && (
                <FormField flex="1 1 8rem">
                  Phase
                  <NativeSelect.Root size="sm">
                    <NativeSelect.Field
                      value={sample.phase ?? "work"}
                      onChange={(event) =>
                        update(index, {
                          phase: event.target.value === "recovery" ? "recovery" : "work",
                        })
                      }
                    >
                      <option value="work">Uphill work</option>
                      <option value="recovery">Recovery</option>
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                </FormField>
              )}
              {intervals && (
                <Measure
                  label="Minute in interval"
                  value={sample.minute}
                  min={1}
                  max={4}
                  step="1"
                  change={(minute) => update(index, { minute })}
                />
              )}
              {cycling && (
                <Measure
                  label="Watts"
                  value={sample.watts}
                  max={10000}
                  change={(watts) => update(index, { watts })}
                />
              )}
              {cycling && (
                <Measure
                  label="RPM"
                  value={sample.rpm}
                  max={1000}
                  change={(rpm) => update(index, { rpm })}
                />
              )}
              {cycling && (
                <Measure
                  label="Resistance"
                  value={sample.resistance}
                  max={10000}
                  change={(resistance) => update(index, { resistance })}
                />
              )}
            </Flex>
            {!intervals && (
              <Stack as="fieldset" gap="1">
                <Text as="legend" fontSize="sm">
                  Speaking comfort
                </Text>
                <Flex gap="1" wrap="wrap">
                  {Object.entries(talkLabels).map(([score, label]) => (
                    <Button
                      key={score}
                      size="xs"
                      type="button"
                      title={label}
                      aria-label={`${score} · ${label}`}
                      aria-pressed={sample.talk === score}
                      variant={sample.talk === score ? "solid" : "outline"}
                      onClick={() =>
                        update(index, { talk: sample.talk === score ? null : (score as TalkScore) })
                      }
                    >
                      {score}
                    </Button>
                  ))}
                  {sample.talk && (
                    <Text alignSelf="center" fontSize="xs">
                      {talkLabels[sample.talk]}
                    </Text>
                  )}
                </Flex>
              </Stack>
            )}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              alignSelf="start"
              onClick={() =>
                change({ ...log, samples: log.samples.filter((_, position) => position !== index) })
              }
            >
              Remove observation
            </Button>
          </Stack>
        ))}
      <Button
        type="button"
        size="sm"
        alignSelf="start"
        variant="outline"
        disabled={log.samples.length >= 360}
        onClick={() =>
          change({
            ...log,
            samples: [
              ...log.samples,
              {
                elapsedSeconds: seconds ?? 0,
                sectionStartedAt,
                ...(intervals || walkingIntervals ? { bout: 1 } : {}),
                ...(walkingIntervals ? { phase: "work" } : {}),
              },
            ],
          })
        }
      >
        Add observation
      </Button>
    </Stack>
  );
};

const ComponentLog = ({
  component,
  log,
  change,
  now,
  timer,
}: {
  component: PrescriptionComponent;
  log: AerobicLog;
  change: (log: AerobicLog | null) => void;
  now: number;
  timer: ReturnType<typeof useWorkoutTimer>["draft"];
}) => {
  const [dismissed, setDismissed] = useState("");
  const benchmark = log.protocol.kind === "cycling_benchmark";
  const cycling = isCycling(log.protocol.kind);
  const active = timer?.activeSection;
  const componentActive =
    active?.target.kind === "component" && active.target.key === component.key;
  const offset = workOffsetSeconds(component);
  const seconds =
    timer?.stoppedAt === null && componentActive
      ? Math.max(0, Math.floor((now - active.startedAt) / 1000) - offset)
      : null;
  const cues = seconds === null ? [] : samplingCues(log.protocol, component, seconds);
  const latest = seconds === null ? undefined : cues.filter((cue) => cue.seconds <= seconds).at(-1);
  const next = seconds === null ? undefined : cues.find((cue) => cue.seconds > seconds);
  const cueId = latest && `${active?.startedAt}:${log.protocol.kind}:${latest.seconds}`;
  const alreadyLogged =
    latest &&
    log.samples.some((sample) =>
      latest.minute === undefined
        ? (sample.cueSeconds ?? sample.elapsedSeconds) === latest.seconds &&
          (sample.sectionStartedAt == null || sample.sectionStartedAt === active?.startedAt)
        : sample.bout === latest.bout && sample.minute === latest.minute,
    );
  const session = useSession();
  const latestSetup = useQuery({
    queryKey: ["aerobic-benchmark-setup", session.status === "signed-in" ? session.ownerId : null],
    queryFn: ({ signal }) =>
      apiRequest<BenchmarkSetup | null>(
        "/api/paideuo/calendar/benchmark-setup",
        "GET",
        undefined,
        signal,
      ),
    enabled: benchmark && log.benchmark === undefined && session.status === "signed-in",
  });
  const setup = (log.benchmark === undefined ? latestSetup.data : log.benchmark) ?? {
    bike: "",
    resistance: null,
    targetRpm: null,
  };
  const finished = timer?.sections.find(
    ({ target }) => target.kind === "component" && target.key === component.key,
  );
  const duration = finished
    ? Math.floor((finished.stoppedAt - finished.startedAt) / 1000) - offset
    : null;
  const missingIntervals =
    (log.protocol.kind === "cycling_4x4" || log.protocol.kind === "walking_intervals") &&
    seconds === null
      ? samplingCues(log.protocol, component, 0).filter(
          ({ bout, minute, phase }) =>
            !log.samples.some(
              (sample) =>
                sample.bout === bout && (phase ? sample.phase === phase : sample.minute === minute),
            ),
        )
      : [];
  return (
    <Stack borderWidth="1px" borderRadius="md" p="3" gap="3">
      <Text fontWeight="semibold">
        {component.name} · {samplingProtocolLabel(log.protocol)}
      </Text>
      {seconds === null && timer?.stoppedAt === null && (
        <Text fontSize="sm">Start this component in the workout timer to begin sampling cues.</Text>
      )}
      {latest &&
        cueId !== dismissed &&
        !alreadyLogged &&
        seconds !== null &&
        seconds - latest.seconds < (latest.bout ? 15 : 60) && (
          <Stack role="status" borderWidth="1px" borderRadius="md" p="2">
            <Text>
              {sampleTime(latest.seconds)} · {latest.bout && `Interval ${latest.bout} · `}
              {latest.phase && (latest.phase === "work" ? "Uphill work · " : "Recovery · ")}
              {latest.power && "Record cycling workload"}
              {latest.power && latest.talk && " and "}
              {latest.talk && "Do the talk test"}
            </Text>
            <Flex gap="2" wrap="wrap">
              <Button
                type="button"
                size="sm"
                disabled={log.samples.length >= 360}
                onClick={() =>
                  change({
                    ...log,
                    samples: [
                      ...log.samples,
                      {
                        elapsedSeconds: latest.bout ? latest.seconds : seconds,
                        sectionStartedAt: active?.startedAt,
                        cueSeconds: latest.seconds,
                        bout: latest.bout,
                        minute: latest.minute,
                        phase: latest.phase,
                      },
                    ],
                  })
                }
              >
                Log sample
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setDismissed(cueId ?? "")}
              >
                Skip cue
              </Button>
            </Flex>
          </Stack>
        )}
      {next && (
        <Text fontSize="sm" color="fg.muted">
          Next cue at {sampleTime(next.seconds)}
        </Text>
      )}
      {log.protocol.kind !== "cycling_4x4" && (
        <Disclosure label="Talk-test passage">
          <Text fontSize="sm">Speak at a natural pace and breathe normally.</Text>
          <Text fontSize="sm">
            The LORD is my shepherd; I shall not want. He maketh me to lie down in green pastures:
            he leadeth me beside the still waters. He restoreth my soul: he leadeth me in the paths
            of righteousness for his name’s sake.
          </Text>
        </Disclosure>
      )}
      {benchmark && (
        <Stack>
          <FormField>
            Bike label
            <Input
              size="sm"
              maxLength={200}
              value={setup.bike}
              onChange={(event) =>
                change({ ...log, benchmark: { ...setup, bike: event.target.value } })
              }
            />
          </FormField>
          <Flex gap="2" wrap="wrap">
            <Measure
              label="Fixed resistance"
              max={10000}
              value={setup.resistance}
              change={(resistance) => change({ ...log, benchmark: { ...setup, resistance } })}
            />
            <Measure
              label="Target RPM"
              min={1}
              max={1000}
              value={setup.targetRpm}
              change={(targetRpm) => change({ ...log, benchmark: { ...setup, targetRpm } })}
            />
            <Measure
              label="Benchmark seconds"
              min={1}
              max={21600}
              step="1"
              value={log.benchmarkSeconds ?? (duration && duration > 0 ? duration : null)}
              change={(benchmarkSeconds) => change({ ...log, benchmarkSeconds })}
            />
            <Measure
              label="Benchmark RPE"
              min={1}
              max={10}
              value={log.benchmarkRpe}
              change={(benchmarkRpe) => change({ ...log, benchmarkRpe })}
            />
          </Flex>
          {log.benchmark &&
            (!setup.bike.trim() || setup.resistance == null || setup.targetRpm == null) && (
              <Text role="status" fontSize="sm">
                Enter all three bike settings or clear the setup.
              </Text>
            )}
          {log.benchmark && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              alignSelf="start"
              onClick={() => change({ ...log, benchmark: null })}
            >
              Clear bike setup
            </Button>
          )}
        </Stack>
      )}
      {log.protocol.kind === "cycling_4x4" && (
        <Text fontSize="sm">
          Enter watts by interval and minute. Enter representative RPM and resistance on one row per
          interval.
        </Text>
      )}
      {missingIntervals.length > 0 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          alignSelf="start"
          disabled={log.samples.length + missingIntervals.length > 360}
          onClick={() =>
            change({
              ...log,
              samples: [
                ...log.samples,
                ...missingIntervals
                  .slice()
                  .reverse()
                  .map(({ seconds, bout, minute, phase }) => ({
                    elapsedSeconds: seconds,
                    bout,
                    minute,
                    phase,
                  })),
              ],
            })
          }
        >
          Fill missing interval rows
        </Button>
      )}
      <Samples
        log={log}
        change={change}
        seconds={seconds}
        sectionStartedAt={componentActive ? active.startedAt : undefined}
      />
      {cycling && (
        <Disclosure label="Bike console averages">
          <Flex gap="2" wrap="wrap">
            <Measure
              label="Console average watts"
              value={log.consoleWatts}
              max={10000}
              change={(consoleWatts) => change({ ...log, consoleWatts })}
            />
            <Measure
              label="Console average RPM"
              value={log.consoleRpm}
              max={1000}
              change={(consoleRpm) => change({ ...log, consoleRpm })}
            />
          </Flex>
        </Disclosure>
      )}
      <Disclosure label="Change protocol for this workout">
        <SamplingProtocolFields
          value={log.protocol}
          change={(protocol) => {
            if (protocol?.kind === log.protocol.kind) change({ ...log, protocol });
            else if (
              !log.samples.length ||
              window.confirm(
                "Changing the protocol will clear this component’s observations. Continue?",
              )
            )
              change(protocol ? { componentKey: log.componentKey, protocol, samples: [] } : null);
          }}
        />
      </Disclosure>
    </Stack>
  );
};

export const AerobicMeasurementEditor = ({
  components,
  logs,
  change,
  timer,
}: {
  components: PrescriptionComponent[];
  logs: AerobicLog[];
  change: (logs: AerobicLog[]) => void;
  timer: ReturnType<typeof useWorkoutTimer>["draft"];
}) => {
  const [now, setNow] = useState(Date.now);
  const running = timer?.stoppedAt === null;
  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(Date.now());
    tick();
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [running]);
  const aerobic = components.filter(
    ({ key, classification }) => key && classification === "aerobic",
  );
  if (!aerobic.length) return null;
  return (
    <Stack gap="2">
      {aerobic.map((component) => {
        const key = component.key!;
        const log = logs.find(({ componentKey }) => componentKey === key);
        const update = (replacement: AerobicLog | null) =>
          change([
            ...logs.filter(({ componentKey }) => componentKey !== key),
            ...(replacement ? [replacement] : []),
          ]);
        return log ? (
          <ComponentLog
            key={key}
            component={component}
            log={log}
            change={update}
            now={now}
            timer={timer}
          />
        ) : (
          <Disclosure key={key} label={`Add aerobic measurements · ${component.name}`}>
            <SamplingProtocolFields
              change={(protocol) => {
                if (protocol) update({ componentKey: key, protocol, samples: [] });
              }}
            />
          </Disclosure>
        );
      })}
    </Stack>
  );
};
