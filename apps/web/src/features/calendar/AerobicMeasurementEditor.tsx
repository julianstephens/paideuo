import { useSession } from "../auth/session";
import { Button, Flex, Input, Stack, Text } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Disclosure, FormField } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import type { PrescriptionComponent } from "../prescriptions/components";
import { AerobicObservationForm, observationLabel } from "./AerobicObservationForm";
import { SamplingProtocolFields } from "../prescriptions/SamplingProtocolFields";
import { samplingProtocolLabel, type SamplingProtocol } from "../prescriptions/samplingProtocols";
import {
  hasMeasurement,
  intervalTimeline,
  isCycling,
  sampleTime,
  samplingCues,
  saveObservationSamples,
  workOffsetSeconds,
  type AerobicLog,
  type AerobicSample,
  type BenchmarkSetup,
  type ObservationEntry,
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

type TimerDraft = ReturnType<typeof useWorkoutTimer>["draft"];

const sameCue = (
  sample: AerobicSample,
  cue: ReturnType<typeof samplingCues>[number],
  sectionStartedAt?: number,
) => {
  if (cue.minute !== undefined) return sample.bout === cue.bout && sample.minute === cue.minute;
  if (cue.phase !== undefined) return sample.bout === cue.bout && sample.phase === cue.phase;
  return (
    (sample.cueSeconds ?? sample.elapsedSeconds) === cue.seconds &&
    (sample.sectionStartedAt == null || sample.sectionStartedAt === sectionStartedAt)
  );
};

const ComponentLog = ({
  component,
  log,
  change,
  changeProtocol,
  hasOtherDrafts,
  entry,
  changeEntry,
  now,
  timer,
}: {
  component: PrescriptionComponent;
  log: AerobicLog;
  change: (log: AerobicLog) => void;
  changeProtocol: (protocol: SamplingProtocol | null) => void;
  hasOtherDrafts: boolean;
  entry?: ObservationEntry;
  changeEntry: (entry?: ObservationEntry) => void;
  now: number;
  timer: TimerDraft;
}) => {
  const [dismissed, setDismissed] = useState("");
  const [feedback, setFeedback] = useState("");
  const captureButton = useRef<HTMLButtonElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [missedOpen, setMissedOpen] = useState(false);
  const benchmark = log.protocol.kind === "cycling_benchmark";
  const cycling = isCycling(log.protocol.kind);
  const cyclingIntervals = log.protocol.kind === "cycling_4x4";
  const walkingIntervals = log.protocol.kind === "walking_intervals";
  const active = timer?.activeSection;
  const componentActive =
    active?.target.kind === "component" && active.target.key === component.key;
  const offset = workOffsetSeconds(component);
  const sectionStartedAt = componentActive ? active.startedAt : undefined;
  const workSeconds =
    timer?.stoppedAt === null && componentActive
      ? Math.floor((now - active.startedAt) / 1000) - offset
      : null;
  const cues = samplingCues(log.protocol, component, workSeconds ?? 0);
  const latest =
    workSeconds == null ? undefined : cues.filter(({ seconds }) => seconds <= workSeconds).at(-1);
  const next = workSeconds == null ? undefined : cues.find(({ seconds }) => seconds > workSeconds);
  const cueId = latest && `${sectionStartedAt}:${log.protocol.kind}:${latest.seconds}`;
  const cueIndex = latest
    ? log.samples.findIndex((sample) => sameCue(sample, latest, sectionStartedAt))
    : -1;
  const showCue =
    latest &&
    cueId !== dismissed &&
    workSeconds != null &&
    workSeconds - latest.seconds < (latest.bout ? 15 : 60);
  const phases =
    cyclingIntervals || walkingIntervals ? intervalTimeline(component, cyclingIntervals) : [];
  const intervalMinutes = cyclingIntervals
    ? phases
        .filter(({ phase }) => phase === "work")
        .map(({ start, end }) => Math.min(4, Math.floor((end - start) / 60)))
    : [];
  const walkingBouts = Math.min(360, Math.max(1, phases.at(-1)?.bout ?? 360));
  const missing =
    (cyclingIntervals || walkingIntervals) && workSeconds == null
      ? cues.filter((cue) => !log.samples.some((sample) => sameCue(sample, cue)))
      : [];

  const open = (sample: AerobicSample, index?: number) => {
    if (entry) return;
    changeEntry({ componentKey: log.componentKey, kind: log.protocol.kind, sample, index });
    setFeedback("");
    setHistoryOpen(false);
    setMissedOpen(false);
  };

  const closeEntry = () => {
    changeEntry();
    window.requestAnimationFrame(() => captureButton.current?.focus());
  };

  const openCue = (cue: NonNullable<typeof latest>, live = false) => {
    const index = log.samples.findIndex((sample) => sameCue(sample, cue, sectionStartedAt));
    if (index >= 0) {
      open(log.samples[index], index);
      return;
    }
    open({
      elapsedSeconds: live && !cue.bout ? (workSeconds ?? cue.seconds) : cue.seconds,
      sectionStartedAt: live ? sectionStartedAt : undefined,
      cueSeconds: cue.seconds,
      bout: cue.bout,
      minute: cue.minute,
      phase: cue.phase,
    });
  };

  const openManual = () => {
    const current =
      workSeconds == null
        ? undefined
        : phases.find(
            ({ start, end, phase }) =>
              workSeconds >= start && workSeconds < end && (!cyclingIntervals || phase === "work"),
          );
    open({
      elapsedSeconds: Math.max(0, workSeconds ?? 0),
      sectionStartedAt,
      bout: current?.bout,
      ...(walkingIntervals ? { phase: current?.phase } : {}),
    });
  };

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

  return (
    <Stack borderWidth="1px" borderRadius="md" p="3" gap="3">
      <Text fontWeight="semibold">
        {component.name} · {samplingProtocolLabel(log.protocol)}
      </Text>
      <Disclosure label="Change protocol">
        <SamplingProtocolFields value={log.protocol} change={changeProtocol} />
        {(hasOtherDrafts || log.samples.length > 0 || (entry && hasMeasurement(entry.sample))) && (
          <Text fontSize="sm">
            Other protocol drafts are kept here. Only the selected protocol is saved with this
            workout.
          </Text>
        )}
      </Disclosure>
      <Stack gap="2">
        {!entry && (
          <Flex gap="2" wrap="wrap">
            <Button
              type="button"
              minH="44px"
              ref={captureButton}
              onClick={openManual}
              disabled={log.samples.length >= 360}
            >
              Add observation
            </Button>
            {showCue && (
              <>
                <Button
                  type="button"
                  minH="44px"
                  variant="outline"
                  disabled={log.samples.length >= 360 && cueIndex < 0}
                  onClick={() => openCue(latest, true)}
                >
                  {cueIndex < 0 ? "Log sample" : "Edit cue observation"}
                </Button>
                {cueIndex < 0 && (
                  <Button
                    type="button"
                    minH="44px"
                    variant="ghost"
                    onClick={() => setDismissed(cueId ?? "")}
                  >
                    Skip cue
                  </Button>
                )}
              </>
            )}
          </Flex>
        )}
        {showCue && !entry && cueIndex < 0 && (
          <Text role="status" fontSize="sm">
            {observationLabel({ elapsedSeconds: latest.seconds, ...latest })} ·{" "}
            {latest.power && "Record workload"}
            {latest.power && latest.talk && " and "}
            {latest.talk && "Do the talk test"}
          </Text>
        )}
        {entry && (
          <AerobicObservationForm
            entry={entry}
            log={log}
            intervalMinutes={intervalMinutes}
            walkingBouts={walkingBouts}
            change={(sample) => changeEntry({ ...entry, sample })}
            save={() => {
              const samples = saveObservationSamples(log, entry);
              change({ ...log, samples });
              closeEntry();
              setFeedback(
                samples.length === log.samples.length && entry.index == null
                  ? `Bike settings updated · Interval ${entry.sample.bout}`
                  : `Observation saved · ${observationLabel(entry.sample)}`,
              );
            }}
            close={closeEntry}
            remove={() => {
              const removed = log.samples[entry.index ?? -1];
              if (!removed) return;
              change({ ...log, samples: log.samples.filter((_, index) => index !== entry.index) });
              closeEntry();
              setFeedback(`Observation removed · ${observationLabel(removed)}`);
            }}
          />
        )}
        <Text role="status" fontSize="sm" color="fg.muted">
          {feedback || (next && `Next cue at ${sampleTime(next.seconds)}`)}
        </Text>
        {feedback && next && (
          <Text fontSize="sm" color="fg.muted">
            Next cue at {sampleTime(next.seconds)}
          </Text>
        )}
      </Stack>
      <Button
        type="button"
        minH="44px"
        variant="outline"
        alignSelf="start"
        aria-expanded={historyOpen}
        onClick={() => setHistoryOpen(!historyOpen)}
      >
        Observations ({log.samples.length})
      </Button>
      {historyOpen && (
        <Stack as="ul" listStyleType="none" maxH="16rem" overflowY="auto" gap="1">
          {log.samples
            .map((sample, index) => ({ sample, index }))
            .reverse()
            .map(({ sample, index }) => (
              <li key={index}>
                <Button
                  type="button"
                  minH="44px"
                  variant="ghost"
                  disabled={Boolean(entry)}
                  whiteSpace="normal"
                  textAlign="start"
                  onClick={() => open(sample, index)}
                >
                  {observationLabel(sample)}
                  {sample.watts != null && ` · ${sample.watts} W`}
                  {sample.rpm != null && ` · ${sample.rpm} RPM`}
                  {sample.resistance != null && ` · Resistance ${sample.resistance}`}
                  {sample.talk && ` · ${sample.talk}`}
                </Button>
              </li>
            ))}
          {!log.samples.length && <li>No observations recorded.</li>}
        </Stack>
      )}
      {missing.length > 0 && (
        <>
          <Button
            type="button"
            minH="44px"
            variant="outline"
            alignSelf="start"
            aria-expanded={missedOpen}
            onClick={() => setMissedOpen(!missedOpen)}
          >
            Missed cues ({missing.length})
          </Button>
          {missedOpen && (
            <Stack as="ul" listStyleType="none" maxH="16rem" overflowY="auto" gap="1">
              {missing.map((cue) => (
                <li key={cue.seconds}>
                  <Button
                    type="button"
                    minH="44px"
                    variant="ghost"
                    disabled={Boolean(entry) || log.samples.length >= 360}
                    onClick={() => openCue(cue)}
                  >
                    {observationLabel({ elapsedSeconds: cue.seconds, ...cue })}
                  </Button>
                </li>
              ))}
            </Stack>
          )}
        </>
      )}
      {!cyclingIntervals && (
        <Disclosure label="Talk-test passage">
          <Text fontSize="sm">Speak at a natural pace and breathe normally.</Text>
          <Text fontSize="sm">
            The LORD is my shepherd; I shall not want. He maketh me to lie down in green pastures:
            he leadeth me beside the still waters. He restoreth my soul: he leadeth me in the paths
            of righteousness for his name’s sake.
          </Text>
        </Disclosure>
      )}
      {cycling && (
        <Disclosure label="Console average watts">
          <Measure
            label="Average watts"
            value={log.consoleWatts}
            max={10000}
            change={(consoleWatts) => change({ ...log, consoleWatts })}
          />
        </Disclosure>
      )}
      {benchmark && (
        <Disclosure label="Benchmark setup and results">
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
        </Disclosure>
      )}
    </Stack>
  );
};

export const AerobicMeasurementEditor = ({
  components,
  logs,
  change,
  inactiveLogs,
  changeInactive,
  entries,
  changeEntries,
  timer,
}: {
  components: PrescriptionComponent[];
  logs: AerobicLog[];
  change: (logs: AerobicLog[]) => void;
  inactiveLogs: AerobicLog[];
  changeInactive: (logs: AerobicLog[]) => void;
  entries: ObservationEntry[];
  changeEntries: (entries: ObservationEntry[]) => void;
  timer: TimerDraft;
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
  const target = timer?.activeSection?.target;
  const primary =
    aerobic.find(({ key }) => target?.kind === "component" && target.key === key) ??
    aerobic.find(({ key }) => logs.some(({ componentKey }) => componentKey === key)) ??
    aerobic[0];
  if (!primary) return null;

  return (
    <Stack gap="2">
      {[primary, ...aerobic.filter((component) => component !== primary)].map((component) => {
        const key = component.key!;
        const log = logs.find(({ componentKey }) => componentKey === key);
        const update = (replacement: AerobicLog | null) =>
          change([
            ...logs.filter(({ componentKey }) => componentKey !== key),
            ...(replacement ? [replacement] : []),
          ]);
        const changeProtocol = (protocol: SamplingProtocol | null) => {
          if (log && protocol?.kind === log.protocol.kind) {
            update({ ...log, protocol });
            return;
          }
          const restored = inactiveLogs.find(
            ({ componentKey, protocol: saved }) =>
              componentKey === key && saved.kind === protocol?.kind,
          );
          changeInactive([
            ...inactiveLogs.filter((candidate) => candidate !== restored),
            ...(log ? [log] : []),
          ]);
          update(restored ?? (protocol ? { componentKey: key, protocol, samples: [] } : null));
        };
        const drafts = inactiveLogs.filter(
          (candidate) =>
            candidate.componentKey === key &&
            (candidate.samples.length > 0 ||
              entries.some(
                (entry) =>
                  entry.componentKey === key &&
                  entry.kind === candidate.protocol.kind &&
                  hasMeasurement(entry.sample),
              )),
        );
        const isThisEntry = (entry: ObservationEntry) =>
          entry.componentKey === key && entry.kind === log?.protocol.kind;
        const editor = log ? (
          <ComponentLog
            key={log.protocol.kind}
            component={component}
            log={log}
            change={update}
            changeProtocol={changeProtocol}
            hasOtherDrafts={drafts.length > 0}
            entry={entries.find(isThisEntry)}
            changeEntry={(entry) =>
              changeEntries([
                ...entries.filter((candidate) => !isThisEntry(candidate)),
                ...(entry ? [entry] : []),
              ])
            }
            now={now}
            timer={timer}
          />
        ) : (
          <>
            <SamplingProtocolFields change={changeProtocol} />
            {drafts.length > 0 && <Text fontSize="sm">Select a protocol to resume its draft.</Text>}
          </>
        );
        return component === primary && log ? (
          <Stack key={key}>{editor}</Stack>
        ) : (
          <Disclosure
            key={key}
            label={
              log
                ? `${component.name} · ${samplingProtocolLabel(log.protocol)}`
                : `Add aerobic measurements · ${component.name}`
            }
          >
            {editor}
          </Disclosure>
        );
      })}
    </Stack>
  );
};
