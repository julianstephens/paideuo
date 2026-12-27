import {
  measurementKey,
  sameMeasurement,
  missingRequiredMeasurements,
  evaluateMeasurementCompleteness,
} from "../overview/measurementCompleteness";
import { AerobicMeasurementEditor } from "./AerobicMeasurementEditor";
import { AerobicMeasurementResults } from "./AerobicMeasurementResults";
import { hasMeasurement, type AerobicLog, type ObservationEntry } from "./aerobicMeasurements";
import { PrescriptionSnapshot } from "./PrescriptionSnapshot";
import { loadPoints } from "../compliance/format";
import {
  Box,
  Button,
  Flex,
  Grid,
  Heading,
  Input,
  NativeSelect,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useEffect, useState } from "react";
import { Disclosure, FormField, Notice } from "../../components/ui";
import { componentDraft, targetDefinitions } from "../prescriptions/components";
import { formatPlannedDuration, formatPlannedRpe } from "../prescriptions/format";
import { fullDate, todayInTimezone } from "./dates";
import {
  observationCategory,
  observationSeverity,
  observationSeverities,
} from "./movement-observations";
import type {
  CalendarSession,
  ComponentExecution,
  ComponentResult,
  SessionCompletion,
} from "./scheduling";
import type { ComponentObservation } from "./scheduling";
import { LegacyWorkoutTiming, SavedWorkoutTiming, useLegacyWorkoutTiming } from "./WorkoutTimer";
import { retrospectiveTiming } from "./retrospectiveTiming";
import {
  acceptsExecutionReason,
  declareOutcome,
  executionStatusLabels,
  outcomeSubmission,
} from "./componentOutcomes";

type ComponentResultDraft = {
  componentKey: string;
  active: boolean;
  load: string;
  unit: string;
  sets: string;
  reps: string;
  rpe: string;
  durationMin: string;
  rounds: string;
  runningMin: string;
  walkingMin: string;
  continuousBoutMin: string;
  aerobicModality: string;
  notes: string;
  observation: ComponentObservation | null;
};

const resultDraft = (componentKey: string, result?: ComponentResult): ComponentResultDraft => ({
  componentKey,
  active: Boolean(result),
  load: result?.load ? String(result.load.value) : "",
  unit: result?.load?.unit ?? "",
  sets: result?.sets == null ? "" : String(result.sets),
  reps: result?.reps ?? "",
  rpe: result?.rpe == null ? "" : String(result.rpe),
  durationMin: result?.durationMin == null ? "" : String(result.durationMin),
  rounds: result?.rounds == null ? "" : String(result.rounds),
  runningMin: result?.runningMin == null ? "" : String(result.runningMin),
  walkingMin: result?.walkingMin == null ? "" : String(result.walkingMin),
  continuousBoutMin: result?.continuousBoutMin == null ? "" : String(result.continuousBoutMin),
  aerobicModality: result?.aerobicModality ?? "",
  notes: result?.notes ?? "",
  observation: result?.observation ?? null,
});

const nullableNumber = (value: string) => (value === "" ? null : Number(value));

type CompletionDraft = {
  completedDate: string;
  duration: string;
  actualStart?: string;
  actualEnd?: string;
  rpe: string;
  notes: string;
  componentResults: ComponentResultDraft[];
  componentExecutions?: ComponentExecution[];
  aerobicMeasurements?: AerobicLog[];
  unavailableMeasurements?: NonNullable<SessionCompletion["unavailableMeasurements"]>;
  inactiveAerobicLogs?: AerobicLog[];
  observationEntries?: ObservationEntry[];
};

export const completionDraftKey = (ownerId: string, sessionId: string, revision: string) =>
  `paideuo-completion-draft:${ownerId}:${sessionId}:${revision}`;

export const clearCompletionDraft = (key: string) => {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Browser storage may be disabled.
  }
};

const readDraft = (key: string): CompletionDraft | undefined => {
  try {
    const value = sessionStorage.getItem(key);
    return value ? (JSON.parse(value) as CompletionDraft) : undefined;
  } catch {
    return undefined;
  }
};

const omitEmptySamples = (logs: AerobicLog[]) =>
  logs.map((log) => ({ ...log, samples: log.samples.filter(hasMeasurement) }));

const completionDefaults = (session: CalendarSession): CompletionDraft => {
  const today = todayInTimezone(session.timezone);
  return {
    completedDate:
      session.completion?.completedDate ??
      (session.scheduledDate < today ? session.scheduledDate : today),
    duration: String(session.completion?.actualDurationMin ?? ""),
    rpe: String(session.completion?.sessionRpe ?? ""),
    notes: session.completion?.notes ?? "",
    unavailableMeasurements: session.completion?.unavailableMeasurements ?? [],
    aerobicMeasurements:
      (session.completion?.aerobicMeasurements &&
        omitEmptySamples(session.completion.aerobicMeasurements)) ??
      (session.status === "completed"
        ? []
        : session.prescription.components.flatMap((component) =>
            component.key && component.samplingProtocol
              ? [{ componentKey: component.key, protocol: component.samplingProtocol, samples: [] }]
              : [],
          )),
    componentResults: session.prescription.components.flatMap((component) =>
      component.key
        ? [
            resultDraft(
              component.key,
              session.componentResults.find((result) => result.componentKey === component.key),
            ),
          ]
        : [],
    ),
    ...(session.componentExecutions?.length
      ? { componentExecutions: session.componentExecutions }
      : {}),
  };
};

// The form writes only modified drafts. The compact card does not carry component
// defaults, so use presence for the schedule badge and exact comparison for detail.
export const hasStoredCompletionDraft = (key: string) => !!readDraft(key);

export const hasCompletionDraft = (key: string, session: CalendarSession) => {
  const draft = readDraft(key);
  return !!draft && JSON.stringify(draft) !== JSON.stringify(completionDefaults(session));
};

export const CompletionForm = ({
  session,
  draftKey,
  legacyTimerKey,
  pending,
  canSave,
  save,
  cancel,
}: {
  session: CalendarSession;
  draftKey: string;
  legacyTimerKey?: string;
  pending: boolean;
  canSave: boolean;
  save: (
    values: SessionCompletion & {
      componentResults: ComponentResult[];
      componentExecutions?: ComponentExecution[];
    },
  ) => void;
  cancel: () => void;
}) => {
  const timer = useLegacyWorkoutTiming(legacyTimerKey);
  const openLegacyDraft = timer.draft?.stoppedAt === null;
  const today = todayInTimezone(session.timezone);
  const [defaults] = useState(() => completionDefaults(session));
  const [draft] = useState(() => readDraft(draftKey) ?? defaults);
  const [completedDate, setDate] = useState(draft.completedDate);
  const [duration, setDuration] = useState(draft.duration);
  const [actualStart, setActualStart] = useState(draft.actualStart ?? "");
  const [actualEnd, setActualEnd] = useState(draft.actualEnd ?? "");
  const [validationTime, setValidationTime] = useState(Date.now);
  const savedTiming = session.completion?.timing;
  // Do not replace timed component evidence or an open browser timer with manual timestamps.
  const canEnterTiming = !timer.draft && !savedTiming?.sections.length;
  const manual = canEnterTiming
    ? retrospectiveTiming(
        actualStart,
        actualEnd,
        duration,
        validationTime,
        duration === defaults.duration ? savedTiming?.activeDurationMs : undefined,
      )
    : {};
  const enteringTiming = canEnterTiming && Boolean(actualStart || actualEnd);
  const timing = timer.timing ?? manual.timing ?? savedTiming;
  const timedMinutes = timing
    ? Math.round((timing.activeDurationMs ?? timing.stoppedAt - timing.startedAt) / 60000)
    : null;
  const [rpe, setRpe] = useState(draft.rpe);
  const [notes, setNotes] = useState(draft.notes);
  const [unavailableMeasurements, setUnavailable] = useState(draft.unavailableMeasurements ?? []);
  const [componentResults, setComponentResults] = useState(draft.componentResults);
  const [componentExecutions, setComponentExecutions] = useState(
    draft.componentExecutions ?? defaults.componentExecutions ?? [],
  );
  const outcomeWrite = outcomeSubmission(
    session.prescription.components.flatMap(({ key }) => (key ? [key] : [])),
    componentExecutions,
    session.componentExecutions ?? [],
    session.status === "completed",
  );
  const [aerobicMeasurements, setAerobicMeasurements] = useState(() =>
    omitEmptySamples(draft.aerobicMeasurements ?? defaults.aerobicMeasurements ?? []),
  );
  const [inactiveAerobicLogs, setInactiveAerobicLogs] = useState(draft.inactiveAerobicLogs ?? []);
  const [observationEntries, setObservationEntries] = useState(draft.observationEntries ?? []);
  const draftValue = JSON.stringify({
    completedDate,
    duration,
    ...(actualStart ? { actualStart } : {}),
    ...(actualEnd ? { actualEnd } : {}),
    rpe,
    notes,
    unavailableMeasurements,
    aerobicMeasurements,
    componentResults,
    ...(componentExecutions.length || outcomeWrite.componentExecutions
      ? { componentExecutions }
      : {}),
    ...(inactiveAerobicLogs.length ? { inactiveAerobicLogs } : {}),
    ...(observationEntries.length ? { observationEntries } : {}),
  });
  const hasChanges = draftValue !== JSON.stringify(defaults);
  useEffect(() => {
    if (!hasChanges) {
      clearCompletionDraft(draftKey);
      return;
    }
    try {
      sessionStorage.setItem(draftKey, draftValue);
    } catch {
      // The form remains usable when browser storage is disabled.
    }
  }, [draftKey, draftValue, hasChanges]);
  const { prescription } = session;
  const timeTarget = formatPlannedDuration(
    prescription.plannedDurationMin,
    prescription.plannedDurationMax,
  );
  const effortTarget =
    formatPlannedRpe(prescription.plannedRpeMin, prescription.plannedRpeMax) ??
    prescription.plannedIntensity;

  const updateResult = (componentKey: string, patch: Partial<ComponentResultDraft>) =>
    setComponentResults((current) =>
      current.map((result) =>
        result.componentKey === componentKey ? { ...result, ...patch } : result,
      ),
    );
  const invalidLoads = componentResults.some(
    ({ active, load, unit }) => active && (load === "") !== (unit.trim() === ""),
  );

  const unfinished = observationEntries.find(
    (entry) =>
      hasMeasurement(entry.sample) &&
      aerobicMeasurements.some(
        ({ componentKey, protocol }) =>
          componentKey === entry.componentKey && protocol.kind === entry.kind,
      ),
  );
  const draftResults = componentResults.flatMap((result) =>
    result.active
      ? [
          {
            ...session.componentResults.find((saved) => saved.componentKey === result.componentKey),
            componentKey: result.componentKey,
            load:
              result.load === "" || result.unit === ""
                ? null
                : { value: Number(result.load), unit: result.unit },
            sets: nullableNumber(result.sets),
            reps: result.reps || null,
            rpe: nullableNumber(result.rpe),
            durationMin: nullableNumber(result.durationMin),
            rounds: nullableNumber(result.rounds),
            runningMin: nullableNumber(result.runningMin),
            walkingMin: nullableNumber(result.walkingMin),
            continuousBoutMin: nullableNumber(result.continuousBoutMin),
            aerobicModality: result.aerobicModality.trim() || null,
            notes: result.notes,
            observation: result.observation,
          },
        ]
      : [],
  );
  const draftSession: CalendarSession = {
    ...session,
    status: "completed",
    componentResults: draftResults,
    completion: {
      completedDate,
      actualDurationMin: timedMinutes ?? nullableNumber(duration),
      sessionRpe: nullableNumber(rpe),
      notes,
      ...(timing ? { timing } : {}),
      aerobicMeasurements: omitEmptySamples(aerobicMeasurements),
    },
  };
  const missingDraft = missingRequiredMeasurements(draftSession, true);
  const indeterminateDraft = evaluateMeasurementCompleteness(draftSession).indeterminate;
  const unfinishedComponent = prescription.components.find(
    ({ key }) => key === unfinished?.componentKey,
  );

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (
          pending ||
          !canSave ||
          invalidLoads ||
          !outcomeWrite.valid ||
          openLegacyDraft ||
          unfinished ||
          manual.error
        )
          return;
        save({
          completedDate,
          actualDurationMin: timing ? null : duration === "" ? null : Number(duration),
          ...((timer.timing ?? manual.timing) ? { timing: timer.timing ?? manual.timing } : {}),
          sessionRpe: rpe === "" ? null : Number(rpe),
          notes,
          unavailableMeasurements: unavailableMeasurements.filter((value) =>
            missingDraft.some((item) => sameMeasurement(value.measurement, item.measurement)),
          ),
          aerobicMeasurements: omitEmptySamples(aerobicMeasurements),
          ...(outcomeWrite.componentExecutions !== undefined
            ? { componentExecutions: outcomeWrite.componentExecutions }
            : {}),
          componentResults: componentResults.flatMap((result) =>
            result.active
              ? [
                  {
                    componentKey: result.componentKey,
                    load:
                      result.load === "" && result.unit === ""
                        ? null
                        : { value: Number(result.load), unit: result.unit },
                    sets: nullableNumber(result.sets),
                    reps: result.reps || null,
                    rpe: nullableNumber(result.rpe),
                    durationMin: nullableNumber(result.durationMin),
                    rounds: nullableNumber(result.rounds),
                    runningMin: nullableNumber(result.runningMin),
                    walkingMin: nullableNumber(result.walkingMin),
                    continuousBoutMin: nullableNumber(result.continuousBoutMin),
                    aerobicModality: result.aerobicModality.trim() || null,
                    notes: result.notes,
                    observation: result.observation,
                  },
                ]
              : [],
          ),
        });
      }}
    >
      <Stack gap="3">
        <LegacyWorkoutTiming timer={timer} disabled={pending} />
        {session.completion?.timing && <SavedWorkoutTiming timing={session.completion.timing} />}
        {indeterminateDraft.length > 0 && (
          <Notice role="status">
            Required cue coverage is unknown for{" "}
            {indeterminateDraft.map((item) => item.component).join(", ")}. Record actual component
            duration if known; no missing cues are inferred.
          </Notice>
        )}
        {missingDraft.length > 0 && (
          <Stack gap="2">
            <Heading as="h3" size="sm">
              Missing required measurements
            </Heading>
            <Text fontSize="sm">
              Record recoverable values below. Mark an outcome unavailable only if it cannot be
              recovered.
            </Text>
            {missingDraft.map((item) => {
              const existing = unavailableMeasurements.find((value) =>
                sameMeasurement(value.measurement, item.measurement),
              );
              return (
                <Stack key={measurementKey(item.measurement)} gap="1">
                  <Text fontSize="sm">
                    {item.component} – {item.label}
                  </Text>
                  <label>
                    <input
                      type="checkbox"
                      disabled={pending}
                      checked={!!existing}
                      onChange={(event) =>
                        setUnavailable((previous) =>
                          event.target.checked
                            ? [
                                ...previous,
                                {
                                  measurement: item.measurement,
                                  reason: "Not recorded; cannot recover",
                                },
                              ]
                            : previous.filter(
                                (value) => !sameMeasurement(value.measurement, item.measurement),
                              ),
                        )
                      }
                    />{" "}
                    Cannot recover measurement
                  </label>
                </Stack>
              );
            })}
          </Stack>
        )}
        <Disclosure label="Workout details">
          <PrescriptionSnapshot prescription={prescription} />
        </Disclosure>
        <AerobicMeasurementEditor
          components={prescription.components}
          logs={aerobicMeasurements}
          change={setAerobicMeasurements}
          inactiveLogs={inactiveAerobicLogs}
          changeInactive={setInactiveAerobicLogs}
          entries={observationEntries}
          changeEntries={setObservationEntries}
          timing={timing}
        />
        <Grid
          templateColumns="repeat(auto-fit, minmax(min(100%, 10rem), 1fr))"
          columnGap="3"
          rowGap="1.5"
        >
          <FormField gridRow="span 3" gridTemplateRows="subgrid" minW="0">
            <span>Completion date</span>
            <Input
              type="date"
              required
              max={today}
              value={completedDate}
              disabled={pending}
              onChange={(event) => setDate(event.target.value)}
            />
          </FormField>
          <FormField gridRow="span 3" gridTemplateRows="subgrid" minW="0">
            <span>Training duration (minutes)</span>
            <Input
              type="number"
              min={0}
              step={1}
              value={
                enteringTiming ? duration : (timedMinutes ?? (openLegacyDraft ? "" : duration))
              }
              readOnly={(Boolean(timing) && !enteringTiming) || openLegacyDraft}
              disabled={pending}
              onChange={(event) => setDuration(event.target.value)}
            />
            {timeTarget && (
              <Text as="span" color="fg.muted" fontSize="sm">
                Target: {timeTarget}
              </Text>
            )}
          </FormField>
          <FormField gridRow="span 3" gridTemplateRows="subgrid" minW="0">
            <span>Session RPE (1–10)</span>
            <Input
              type="number"
              min={1}
              max={10}
              step="any"
              value={rpe}
              disabled={pending}
              onChange={(event) => setRpe(event.target.value)}
            />
            {effortTarget && (
              <Text as="span" color="fg.muted" fontSize="sm">
                Target: {effortTarget}
              </Text>
            )}
          </FormField>
        </Grid>
        {canEnterTiming && (
          <Disclosure
            label={
              savedTiming ? "Correct actual workout time" : "Add actual workout time (optional)"
            }
          >
            <Stack gap="2">
              <Text fontSize="sm" color="fg.muted">
                Enter when you actually trained, not when you logged the completion. Google Health
                uses this window to find heart-rate samples. Times use your device timezone (
                {Intl.DateTimeFormat().resolvedOptions().timeZone}).
                {savedTiming && " Leave both fields blank to keep the saved timing."}
              </Text>
              <Grid templateColumns="repeat(auto-fit, minmax(min(100%, 14rem), 1fr))" gap="2">
                <FormField minW="0">
                  <span>Actual start</span>
                  <Input
                    type="datetime-local"
                    value={actualStart}
                    disabled={pending}
                    onChange={(event) => {
                      setActualStart(event.target.value);
                      setValidationTime(Date.now());
                    }}
                  />
                </FormField>
                <FormField minW="0">
                  <span>Actual end</span>
                  <Input
                    type="datetime-local"
                    value={actualEnd}
                    disabled={pending}
                    onChange={(event) => {
                      setActualEnd(event.target.value);
                      setValidationTime(Date.now());
                    }}
                  />
                </FormField>
              </Grid>
              <Text fontSize="sm" color="fg.muted">
                Leave training duration blank to use elapsed time; otherwise the entered active
                minutes are preserved.
              </Text>
            </Stack>
          </Disclosure>
        )}
        {manual.error && <Notice role="alert">{manual.error}</Notice>}
        {!timer.draft && !timing && (
          <Text fontSize="sm" color="fg.muted">
            Exclude optional recovery from training duration.
          </Text>
        )}
        {session.prescription.components.length > 0 && (
          <Disclosure
            label={`Component outcomes (${componentExecutions.length}/${session.prescription.components.length})`}
          >
            <Stack gap="3">
              <Text fontSize="sm" color="fg.muted">
                Declare what happened independently of actual results. Not recorded means unknown;
                unresolved is an explicit declaration.
              </Text>
              {session.prescription.components.map((component) => {
                const key = component.key;
                if (!key) return null;
                const outcome = componentExecutions.find((entry) => entry.componentKey === key);
                const name = component.routine
                  ? `${component.name} · Round ${component.routine.round}`
                  : component.name;
                return (
                  <Stack key={key} gap="1">
                    <FormField>
                      {name}
                      <NativeSelect.Root size="sm" disabled={pending}>
                        <NativeSelect.Field
                          value={outcome?.status ?? ""}
                          onChange={(event) => {
                            const status = event.target.value as ComponentExecution["status"] | "";
                            setComponentExecutions((current) =>
                              declareOutcome(current, key, status, Date.now(), ""),
                            );
                          }}
                        >
                          <option value="">Not recorded</option>
                          {Object.entries(executionStatusLabels).map(([status, label]) => (
                            <option key={status} value={status}>
                              {label}
                            </option>
                          ))}
                        </NativeSelect.Field>
                        <NativeSelect.Indicator />
                      </NativeSelect.Root>
                    </FormField>
                    {outcome && acceptsExecutionReason(outcome.status) && (
                      <FormField>
                        Reason (optional)
                        <Input
                          size="sm"
                          defaultValue={outcome.reason ?? ""}
                          key={outcome.status}
                          disabled={pending}
                          maxLength={10000}
                          onChange={(event) => {
                            const reason = event.target.value;
                            setComponentExecutions((current) =>
                              declareOutcome(current, key, outcome.status, Date.now(), reason),
                            );
                          }}
                        />
                      </FormField>
                    )}
                  </Stack>
                );
              })}
              {!outcomeWrite.valid && (
                <Notice role="alert">
                  Declare all component outcomes, or leave all unrecorded for this new completion.
                </Notice>
              )}
            </Stack>
          </Disclosure>
        )}
        {session.prescription.components.length > 0 && (
          <Disclosure
            label={`Component results (${componentResults.filter(({ active }) => active).length})`}
          >
            <Stack gap="3">
              {session.prescription.components.map((component) => {
                const result = component.key
                  ? componentResults.find(({ componentKey }) => componentKey === component.key)
                  : undefined;
                if (!result) return null;
                const targets = component.routine
                  ? undefined
                  : componentDraft(0, component).targets;
                return (
                  <Box key={result.componentKey} borderWidth="1px" borderRadius="md" p="3">
                    <Stack gap="3">
                      <Flex align="center" justify="space-between" gap="2" wrap="wrap">
                        <Heading as="h3" size="sm">
                          {component.name}
                          {component.routine && (
                            <Text as="span" display="block" fontSize="xs" color="fg.muted">
                              {component.routine.name} · Round {component.routine.round}
                            </Text>
                          )}
                        </Heading>
                        <Button
                          type="button"
                          size="sm"
                          variant={result.active ? "outline" : "subtle"}
                          disabled={pending}
                          onClick={() =>
                            updateResult(result.componentKey, {
                              ...(result.active ? {} : { ...resultDraft(result.componentKey) }),
                              active: !result.active,
                            })
                          }
                        >
                          {result.active ? "Remove result" : "Add result"}
                        </Button>
                      </Flex>
                      <Flex wrap="wrap" gapX="3" gapY="1" fontSize="sm" color="fg.muted">
                        {targetDefinitions
                          .filter(({ key }) => key !== "segments" && targets?.[key])
                          .map(({ key, label }) => (
                            <Text key={key}>
                              {label}:{" "}
                              {targets?.[key]
                                ?.filter(Boolean)
                                .join(
                                  key === "duration" || key === "intensity" || key === "grade"
                                    ? "–"
                                    : " ",
                                )}
                            </Text>
                          ))}
                      </Flex>
                      {component.instructions && (
                        <Disclosure label="Workout instructions">
                          <Text whiteSpace="pre-wrap">{component.instructions}</Text>
                        </Disclosure>
                      )}
                      {result.active && (
                        <>
                          <Grid gap="3" templateColumns={{ base: "1fr", sm: "repeat(2, 1fr)" }}>
                            <FormField>
                              Load
                              <Input
                                type="number"
                                min={0}
                                step="any"
                                value={result.load}
                                disabled={pending}
                                onChange={(event) =>
                                  updateResult(result.componentKey, { load: event.target.value })
                                }
                              />
                            </FormField>
                            <FormField>
                              Load unit
                              <Input
                                maxLength={32}
                                placeholder="kg, lb, bodyweight…"
                                value={result.unit}
                                disabled={pending}
                                onChange={(event) =>
                                  updateResult(result.componentKey, { unit: event.target.value })
                                }
                              />
                            </FormField>
                            <FormField>
                              Sets
                              <Input
                                type="number"
                                min={0}
                                step={1}
                                value={result.sets}
                                disabled={pending}
                                onChange={(event) =>
                                  updateResult(result.componentKey, { sets: event.target.value })
                                }
                              />
                            </FormField>
                            <FormField>
                              Reps
                              <Input
                                maxLength={200}
                                value={result.reps}
                                disabled={pending}
                                onChange={(event) =>
                                  updateResult(result.componentKey, { reps: event.target.value })
                                }
                              />
                            </FormField>
                            <FormField>
                              RPE (1–10)
                              <Input
                                type="number"
                                min={1}
                                max={10}
                                step="any"
                                value={result.rpe}
                                disabled={pending}
                                onChange={(event) =>
                                  updateResult(result.componentKey, { rpe: event.target.value })
                                }
                              />
                            </FormField>
                            <FormField>
                              Elapsed component duration (minutes)
                              <Input
                                type="number"
                                min={0}
                                step={1}
                                value={result.durationMin}
                                disabled={pending}
                                onChange={(event) =>
                                  updateResult(result.componentKey, {
                                    durationMin: event.target.value,
                                  })
                                }
                              />
                            </FormField>
                            <FormField>
                              Rounds
                              <Input
                                type="number"
                                min={0}
                                step={1}
                                value={result.rounds}
                                disabled={pending}
                                onChange={(event) =>
                                  updateResult(result.componentKey, {
                                    rounds: event.target.value,
                                  })
                                }
                              />
                            </FormField>
                            <FormField>
                              Running minutes
                              <Input
                                type="number"
                                min={0}
                                step={1}
                                value={result.runningMin}
                                disabled={pending}
                                onChange={(event) =>
                                  updateResult(result.componentKey, {
                                    runningMin: event.target.value,
                                  })
                                }
                              />
                            </FormField>
                            <FormField>
                              Walking minutes
                              <Input
                                type="number"
                                min={0}
                                step={1}
                                value={result.walkingMin}
                                disabled={pending}
                                onChange={(event) =>
                                  updateResult(result.componentKey, {
                                    walkingMin: event.target.value,
                                  })
                                }
                              />
                            </FormField>
                            <FormField>
                              Longest continuous bout (minutes)
                              <Input
                                type="number"
                                min={0}
                                step={1}
                                value={result.continuousBoutMin}
                                disabled={pending}
                                onChange={(event) =>
                                  updateResult(result.componentKey, {
                                    continuousBoutMin: event.target.value,
                                  })
                                }
                              />
                            </FormField>
                            <FormField>
                              Aerobic modality
                              <Input
                                maxLength={64}
                                placeholder="run, walk, cycle…"
                                value={result.aerobicModality}
                                disabled={pending}
                                onChange={(event) =>
                                  updateResult(result.componentKey, {
                                    aerobicModality: event.target.value,
                                  })
                                }
                              />
                            </FormField>
                            {(result.observation ||
                              component.name
                                .toLowerCase()
                                .replace(/[-_]/g, " ")
                                .includes("front squat") ||
                              result.componentKey.toLowerCase().includes("front-squat")) && (
                              <>
                                <FormField>
                                  {observationCategory(
                                    result.observation?.category ?? "knee_tracking",
                                  )}{" "}
                                  observation
                                  <select
                                    disabled={pending}
                                    value={result.observation?.severity ?? ""}
                                    onChange={(event) => {
                                      const severity = observationSeverities.find(
                                        (value) => value === event.target.value,
                                      );
                                      updateResult(result.componentKey, {
                                        observation:
                                          severity === undefined
                                            ? null
                                            : {
                                                category:
                                                  result.observation?.category ?? "knee_tracking",
                                                severity,
                                                context: result.observation?.context ?? "",
                                                notes: result.observation?.notes ?? "",
                                              },
                                      });
                                    }}
                                    style={{ width: "100%", minHeight: "40px" }}
                                  >
                                    <option value="">No observation recorded</option>
                                    {observationSeverities.map((severity) => (
                                      <option key={severity} value={severity}>
                                        {observationSeverity(
                                          result.observation?.category ?? "knee_tracking",
                                          severity,
                                        )}
                                      </option>
                                    ))}
                                  </select>
                                </FormField>
                                {result.observation && (
                                  <>
                                    <FormField>
                                      Conditions / context
                                      <Input
                                        maxLength={200}
                                        value={result.observation.context}
                                        disabled={pending}
                                        onChange={(event) =>
                                          updateResult(result.componentKey, {
                                            observation: {
                                              ...result.observation!,
                                              context: event.target.value,
                                            },
                                          })
                                        }
                                      />
                                    </FormField>
                                    <FormField>
                                      Observation notes
                                      <Textarea
                                        maxLength={10000}
                                        value={result.observation.notes}
                                        disabled={pending}
                                        onChange={(event) =>
                                          updateResult(result.componentKey, {
                                            observation: {
                                              ...result.observation!,
                                              notes: event.target.value,
                                            },
                                          })
                                        }
                                      />
                                    </FormField>
                                  </>
                                )}
                              </>
                            )}
                          </Grid>
                          <FormField>
                            Component notes
                            <Textarea
                              maxLength={10000}
                              value={result.notes}
                              disabled={pending}
                              onChange={(event) =>
                                updateResult(result.componentKey, { notes: event.target.value })
                              }
                            />
                          </FormField>
                        </>
                      )}
                    </Stack>
                  </Box>
                );
              })}
            </Stack>
          </Disclosure>
        )}
        <FormField>
          Completion notes
          <Textarea
            value={notes}
            maxLength={10000}
            disabled={pending}
            onChange={(event) => setNotes(event.target.value)}
          />
        </FormField>
        <Flex gap="2" wrap="wrap">
          {invalidLoads && (
            <Notice role="alert">Enter both load and unit, or clear both fields.</Notice>
          )}
          {unfinished && (
            <Text role="status" fontSize="sm">
              Save or discard the open observation
              {unfinishedComponent ? ` for ${unfinishedComponent.name}` : ""} before saving this
              workout.
            </Text>
          )}
          <Button
            type="submit"
            loading={pending}
            disabled={
              !canSave ||
              invalidLoads ||
              !outcomeWrite.valid ||
              openLegacyDraft ||
              Boolean(unfinished) ||
              Boolean(manual.error)
            }
          >
            {session.status === "completed" ? "Save completion details" : "Save completion"}
          </Button>
          <Button type="button" variant="outline" disabled={pending} onClick={cancel}>
            Workout details
          </Button>
        </Flex>
      </Stack>
    </form>
  );
};

const targetDifference = (
  actual: number | null,
  min: number | null | undefined,
  max: number | null | undefined,
): string | null => {
  if (actual == null) return null;
  if (min != null && actual < min) return "below target";
  const upper = max ?? min;
  return upper != null && actual > upper ? "above target" : null;
};

const PrescriptionDifferences = ({
  completion,
  prescription,
}: {
  completion: SessionCompletion;
  prescription: CalendarSession["prescription"];
}) => {
  const { plannedDurationMin, plannedDurationMax, plannedRpeMin, plannedRpeMax } = prescription;
  const durationDifference = targetDifference(
    completion.actualDurationMin,
    plannedDurationMin,
    plannedDurationMax,
  );
  const rpeDifference = targetDifference(completion.sessionRpe, plannedRpeMin, plannedRpeMax);
  if (!durationDifference && !rpeDifference) return null;
  return (
    <Disclosure label="Differences from prescription">
      <Stack gap="1" fontSize="sm">
        {durationDifference && (
          <Text>
            Duration was {durationDifference} ({completion.actualDurationMin} min logged,{" "}
            {formatPlannedDuration(plannedDurationMin, plannedDurationMax)} prescribed).
          </Text>
        )}
        {rpeDifference && (
          <Text>
            Effort was {rpeDifference} ({completion.sessionRpe} RPE logged,{" "}
            {formatPlannedRpe(plannedRpeMin, plannedRpeMax)} prescribed).
          </Text>
        )}
      </Stack>
    </Disclosure>
  );
};

export const CompletionResults = ({
  completion,
  sessionLoad,
  componentResults = [],
  componentExecutions = [],
  prescription,
  title = "Actual results",
  showAerobicMeasurements = true,
}: {
  completion: SessionCompletion | null;
  sessionLoad: number | null;
  componentResults?: ComponentResult[];
  componentExecutions?: ComponentExecution[];
  prescription?: CalendarSession["prescription"];
  title?: string;
  showAerobicMeasurements?: boolean;
}) => (
  <Stack gap="2">
    <Heading as="h3" size="sm">
      {title}
    </Heading>
    {completion ? (
      <>
        <Text>Completed {fullDate(completion.completedDate)}</Text>
        <Text>
          {completion.actualDurationMin === null
            ? "Duration unspecified"
            : `${completion.actualDurationMin} min`}
          {" · "}
          {completion.sessionRpe === null
            ? "Session RPE unspecified"
            : `Session RPE ${completion.sessionRpe}`}
        </Text>
        {prescription && (
          <PrescriptionDifferences completion={completion} prescription={prescription} />
        )}
        {sessionLoad !== null && <Text>Session load {loadPoints(sessionLoad)}</Text>}
        {completion.timing && <SavedWorkoutTiming timing={completion.timing} />}
        {completion.notes && <Text whiteSpace="pre-wrap">{completion.notes}</Text>}
        {showAerobicMeasurements && completion.aerobicMeasurements && (
          <AerobicMeasurementResults
            logs={completion.aerobicMeasurements}
            components={prescription?.components}
          />
        )}
        {Boolean(prescription?.components.length) && (
          <Disclosure
            label={`Component outcomes (${componentExecutions.length}/${prescription?.components.length})`}
          >
            <Stack gap="2">
              {prescription?.components.map((component, index) => {
                const outcome = componentExecutions.find(
                  (entry) => entry.componentKey === component.key,
                );
                return (
                  <Box key={component.key ?? index}>
                    <Text fontWeight="medium">
                      {component.name}
                      {component.routine && ` · Round ${component.routine.round}`}
                    </Text>
                    <Text fontSize="sm">
                      {outcome ? executionStatusLabels[outcome.status] : "Not recorded"}
                    </Text>
                    {outcome?.reason && (
                      <Text fontSize="sm" whiteSpace="pre-wrap">
                        {outcome.reason}
                      </Text>
                    )}
                  </Box>
                );
              })}
            </Stack>
          </Disclosure>
        )}
        {componentResults.length > 0 && (
          <Disclosure label={`Component results (${componentResults.length})`}>
            <Stack gap="2">
              {componentResults.map((result) => {
                const name =
                  prescription?.components.find(
                    (component) => component.key === result.componentKey,
                  )?.name ?? "Workout component";
                const summary = [
                  result.sets != null && result.reps != null
                    ? `${result.sets} × ${result.reps}`
                    : result.sets != null
                      ? `${result.sets} sets`
                      : result.reps != null
                        ? `${result.reps} reps`
                        : null,
                  result.load && `${result.load.value} ${result.load.unit}`,
                  result.rpe != null && `RPE ${result.rpe}`,
                  result.durationMin != null && `${result.durationMin} min`,
                  result.rounds != null && `${result.rounds} rounds`,
                  result.runningMin != null && `${result.runningMin} running min`,
                  result.walkingMin != null && `${result.walkingMin} walking min`,
                  result.continuousBoutMin != null &&
                    `${result.continuousBoutMin} min continuous bout`,
                  result.aerobicModality,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <Box key={result.componentKey} borderTopWidth="1px" pt="2">
                    <Text fontWeight="medium">{name}</Text>
                    {summary && <Text fontSize="sm">{summary}</Text>}
                    {result.strengthSets?.map((set) => (
                      <Text key={set.setNumber} fontSize="sm">
                        {[
                          `Set ${set.setNumber}`,
                          set.load && `${set.load.value} ${set.load.unit}`,
                          set.reps && `${set.reps} reps`,
                          set.rpe != null && `RPE ${set.rpe}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        {set.notes && (
                          <Text as="span" display="block" whiteSpace="pre-wrap" color="fg.muted">
                            {set.notes}
                          </Text>
                        )}
                      </Text>
                    ))}
                    {result.notes && <Text whiteSpace="pre-wrap">{result.notes}</Text>}
                    {result.observation && (
                      <Text fontSize="sm">
                        {observationCategory(result.observation.category)}
                        {": "}
                        {observationSeverity(
                          result.observation.category,
                          result.observation.severity,
                        )}
                        {result.observation.context && ` · ${result.observation.context}`}
                        {result.observation.notes && ` · ${result.observation.notes}`}
                      </Text>
                    )}
                  </Box>
                );
              })}
            </Stack>
          </Disclosure>
        )}
      </>
    ) : (
      <Notice>No completion details recorded.</Notice>
    )}
  </Stack>
);
