import {
  array,
  boolean,
  choice,
  date,
  dateRange,
  idParameter,
  integer,
  noStore,
  nullable,
  number,
  object,
  operation,
  parameter,
  ref,
  text,
  timestamp,
} from "./shared.mjs";

const duration = nullable({ ...integer, minimum: 0 });
const rpe = nullable({ ...number, minimum: 1, maximum: 10 });
const intensity = choice("easy", "moderate", "hard", "maximal");
const workoutType = choice("climbing", "strength", "conditioning", "mobility", "other", "rest");
const load = object({ value: number, unit: text });
const prescribedFields = {
  title: { ...text, minLength: 1, maxLength: 200 },
  sessionType: workoutType,
  description: { ...text, maxLength: 10000 },
  notes: { ...text, maxLength: 10000 },
  requiredMeasurements: array(choice("duration", "rpe")),
  plannedDurationMin: duration,
  plannedDurationMax: duration,
  plannedRpeMin: rpe,
  plannedRpeMax: rpe,
  plannedIntensity: nullable(intensity),
  optional: boolean,
  kind: text,
  rest: boolean,
  components: array(ref("PrescriptionComponent")),
};
const componentFields = {
  key: text,
  exerciseId: text,
  name: text,
  instructions: text,
  durationMin: duration,
  durationMax: duration,
  classification: nullable(choice("aerobic", "strength", "movement", "mobility", "other")),
  optional: boolean,
  routine: object({ id: text, name: text, round: integer }),
  samplingProtocol: nullable(ref("SamplingProtocol")),
  targets: nullable(ref("ComponentTargets")),
};
const resultFields = {
  componentKey: text,
  load: nullable(ref("ComponentResultLoad")),
  sets: nullable(integer),
  strengthSets: { ...array(ref("StrengthSetResult")), maxItems: 1000 },
  reps: nullable(text),
  rpe,
  durationMin: nullable(number),
  rounds: nullable(integer),
  runningMin: nullable(number),
  walkingMin: nullable(number),
  continuousBoutMin: nullable(number),
  aerobicModality: nullable(text),
  notes: text,
  observation: nullable(ref("ComponentObservation")),
};
const completionFields = {
  completedDate: date,
  actualDurationMin: duration,
  timing: ref("WorkoutTiming"),
  aerobicMeasurements: array(ref("AerobicLog")),
  unavailableMeasurements: array(
    object({
      measurement: {
        oneOf: [
          object({ scope: choice("session"), field: choice("duration", "rpe") }),
          object({
            scope: choice("component"),
            componentKey: text,
            field: choice("duration", "sets", "reps", "load", "rpe", "aerobicWatts", "aerobicTalk"),
          }),
          object({
            scope: choice("cue"),
            componentKey: text,
            cueKey: text,
            field: choice("watts", "talk"),
          }),
        ],
      },
      reason: text,
    }),
  ),
  sessionRpe: rpe,
  notes: { ...text, maxLength: 10000 },
};
const executionFields = {
  revision: text,
  status: choice("planned", "completed", "skipped", "rest"),
  completion: nullable(ref("SessionCompletion")),
  componentResults: array(ref("ComponentResult")),
  componentExecutions: {
    ...array(ref("ComponentExecution")),
    description:
      "Explicit lifecycle evidence only. Missing component keys have unknown status; do not infer from measurements.",
  },
  componentExecutionRevision: {
    ...text,
    description:
      "Separate verified receipt correction revision; use for native component outcome corrections, not the publication revision.",
  },
  componentExecutionCorrectionCount: { ...integer, minimum: 0 },
  sessionLoad: nullable(number),
  measurementCompleteness: ref("MeasurementCompleteness"),
};
const counts = { scheduled: integer, completed: integer, skipped: integer };
const intensityBucket = object({ sessions: integer, plannedMinutes: nullable(number) });

export const schemas = {
  PrescriptionInput: object(
    {
      ...prescribedFields,
      components: array(ref("PrescriptionComponentInput")),
      plannedRpe: nullable(object({ min: rpe, max: rpe }, [])),
    },
    ["title", "sessionType"],
  ),
  PrescriptionSnapshot: object(
    { ...prescribedFields, trainingPeriod: choice("am", "midday", "pm") },
    [
      "title",
      "sessionType",
      "description",
      "notes",
      "plannedDurationMin",
      "plannedIntensity",
      "components",
    ],
  ),
  PrescriptionComponent: object(componentFields, ["name", "instructions", "durationMin"]),
  PrescriptionComponentInput: object(
    {
      ...componentFields,
      trainingClassification: componentFields.classification,
      routine: nullable(componentFields.routine),
      key: nullable(text),
      instructions: nullable(text),
    },
    ["name"],
  ),
  ComponentTargets: object(
    {
      sets: integer,
      reps: text,
      repetitions: integer,
      segments: array(
        object(
          {
            type: choice("warmup", "work", "recovery", "cooldown"),
            duration_seconds: integer,
            modality: choice("running", "walking"),
          },
          ["type", "duration_seconds"],
        ),
      ),
      load,
      intensity: object({ value: number, min: number, max: number, scale: choice("RPE") }, [
        "scale",
      ]),
      grade: object({ min: text, max: text }, []),
      angle_degrees: number,
      climbing: object(
        {
          problemCount: { ...integer, minimum: 1, maximum: 1000 },
          maxAttemptsPerProblem: { ...integer, minimum: 1, maximum: 1000 },
          maxTotalAttempts: { ...integer, minimum: 1, maximum: 10000 },
          restSeconds: { ...integer, minimum: 0, maximum: 86400 },
          selectionCriteria: { ...text, minLength: 1, maxLength: 2000 },
          stoppingConditions: { ...array({ ...text, minLength: 1, maxLength: 500 }), maxItems: 30 },
        },
        [],
      ),
      work_seconds: number,
      rest_seconds: number,
      requiredMeasurements: array(
        choice("duration", "sets", "reps", "load", "rpe", "aerobicWatts", "aerobicTalk"),
      ),
    },
    [],
  ),
  SamplingProtocol: object(
    {
      kind: choice(
        "cycling_continuous",
        "cycling_endurance",
        "cycling_benchmark",
        "cycling_4x4",
        "walking",
        "walking_intervals",
        "run_walk",
      ),
      intervalMinutes: choice(5, 10),
      requiredCueMeasurements: array(choice("watts", "talk")),
    },
    ["kind"],
  ),
  BenchmarkSetup: object({ bike: text, resistance: nullable(number), targetRpm: nullable(number) }),
  AerobicSample: object(
    {
      elapsedSeconds: number,
      sectionStartedAt: nullable(timestamp),
      cueSeconds: nullable(number),
      bout: nullable(integer),
      phase: choice("work", "recovery"),
      minute: nullable(integer),
      watts: nullable(number),
      rpm: nullable(number),
      resistance: nullable(number),
      talk: nullable(choice("POS", "EQ", "NEG")),
    },
    ["elapsedSeconds"],
  ),
  AerobicLog: object(
    {
      componentKey: text,
      protocol: ref("SamplingProtocol"),
      samples: array(ref("AerobicSample")),
      consoleWatts: nullable(number),
      consoleRpm: nullable(number),
      benchmark: nullable(ref("BenchmarkSetup")),
      benchmarkSeconds: nullable(number),
      benchmarkRpe: rpe,
    },
    ["componentKey", "protocol", "samples"],
  ),
  WorkoutTiming: object(
    {
      startedAt: timestamp,
      stoppedAt: timestamp,
      sections: array(ref("TimedSection")),
      activeDurationMs: { ...integer, minimum: 0 },
    },
    ["startedAt", "stoppedAt", "sections"],
  ),
  TimedSection: object(
    {
      target: { oneOf: [ref("TimedComponent"), ref("TimedRoutine")] },
      label: text,
      startedAt: timestamp,
      stoppedAt: timestamp,
      activeDurationMs: { ...integer, minimum: 0 },
    },
    ["target", "label", "startedAt", "stoppedAt"],
  ),
  TimedComponent: object({ kind: choice("component"), key: text }),
  TimedRoutine: object({ kind: choice("routine"), id: text, round: integer }),
  ComponentResult: object(
    resultFields,
    Object.keys(resultFields).filter((key) => key !== "strengthSets"),
  ),
  ComponentResultLoad: load,
  ComponentExecution: object(
    {
      componentKey: text,
      status: choice("unresolved", "completed_as_prescribed", "modified", "skipped"),
      resolvedAt: nullable(timestamp),
      reason: { ...text, minLength: 1, maxLength: 10000 },
    },
    ["componentKey", "status", "resolvedAt"],
  ),
  StrengthSetLoad: object({
    value: { ...number, minimum: 0 },
    unit: { ...text, minLength: 1, maxLength: 32 },
  }),
  StrengthSetResult: object(
    {
      setNumber: { ...integer, minimum: 1, maximum: 2_147_483_648 },
      load: nullable(ref("StrengthSetLoad")),
      reps: nullable({ ...text, maxLength: 200 }),
      rpe,
      recordedAt: nullable({ ...timestamp, minimum: 0 }),
      notes: { ...text, maxLength: 10000 },
    },
    ["setNumber", "load", "reps", "rpe", "recordedAt"],
  ),
  ComponentResultInput: object(resultFields, ["componentKey"]),
  ComponentObservation: object({
    category: text,
    severity: choice("none", "mild", "pronounced", "not_assessed"),
    context: text,
    notes: text,
  }),
  SessionCompletion: object(completionFields, [
    "completedDate",
    "actualDurationMin",
    "sessionRpe",
    "notes",
  ]),
  SessionCompletionInput: object({ ...completionFields, timing: ref("WorkoutTimingInput") }, [
    "completedDate",
  ]),
  WorkoutTimingInput: object(
    {
      startedAt: timestamp,
      stoppedAt: timestamp,
      sections: array(ref("TimedSectionInput")),
      activeDurationMs: { ...integer, minimum: 0 },
    },
    ["startedAt", "stoppedAt", "sections"],
  ),
  TimedSectionInput: object(
    {
      target: { oneOf: [ref("TimedComponent"), ref("TimedRoutine")] },
      label: text,
      startedAt: timestamp,
      stoppedAt: timestamp,
      activeDurationMs: { ...integer, minimum: 0 },
    },
    ["target", "startedAt", "stoppedAt"],
  ),
  ExecutionUpdate: { oneOf: [ref("CompleteSession"), ref("ChangeSkippedSession")] },
  CompleteSession: object(
    {
      revision: text,
      action: choice("complete", "edit-completion"),
      completion: ref("SessionCompletionInput"),
      componentResults: array(ref("ComponentResultInput")),
      componentExecutions: { ...array(ref("ComponentExecution")), maxItems: 1000 },
    },
    ["revision", "action", "completion"],
  ),
  ChangeSkippedSession: object({ revision: text, action: choice("skip", "restore") }),
  MeasurementReference: {
    oneOf: [
      object({ scope: choice("session"), field: choice("duration", "rpe") }),
      object({
        scope: choice("component"),
        componentKey: text,
        field: choice("duration", "sets", "reps", "load", "rpe", "aerobicWatts", "aerobicTalk"),
      }),
      object({
        scope: choice("cue"),
        componentKey: text,
        cueKey: text,
        field: choice("watts", "talk"),
      }),
    ],
  },
  MeasurementOutcome: object(
    {
      measurement: ref("MeasurementReference"),
      component: text,
      state: choice("recorded", "missing", "unavailable"),
      reason: text,
    },
    ["measurement", "component", "state"],
  ),
  IndeterminateMeasurement: object({ componentKey: text, component: text, reason: text }),
  MeasurementCompleteness: object({
    state: choice(
      "complete",
      "incomplete",
      "resolved-unavailable",
      "indeterminate",
      "not-applicable",
    ),
    outcomes: array(ref("MeasurementOutcome")),
    indeterminate: array(ref("IndeterminateMeasurement")),
    counts: object({
      eligible: integer,
      recorded: integer,
      missing: integer,
      unavailable: integer,
      indeterminate: integer,
    }),
  }),
  SessionExecutionState: object(
    executionFields,
    Object.keys(executionFields).filter(
      (key) =>
        ![
          "measurementCompleteness",
          "componentExecutions",
          "componentExecutionRevision",
          "componentExecutionCorrectionCount",
        ].includes(key),
    ),
  ),
  CalendarSession: object(
    {
      ...executionFields,
      id: text,
      programId: nullable(text),
      programName: nullable(text),
      timezone: text,
      scheduledDate: date,
      originalDate: date,
      manuallyMoved: boolean,
      prescription: ref("PrescriptionSnapshot"),
    },
    [
      ...Object.keys(executionFields).filter(
        (key) =>
          ![
            "measurementCompleteness",
            "componentExecutions",
            "componentExecutionRevision",
            "componentExecutionCorrectionCount",
          ].includes(key),
      ),
      "id",
      "programId",
      "programName",
      "timezone",
      "scheduledDate",
      "originalDate",
      "manuallyMoved",
      "prescription",
    ],
  ),
  CalendarTrainingWeek: object({
    programId: text,
    programName: text,
    blockName: text,
    week: integer,
    durationWeeks: integer,
    startDate: date,
  }),
  CalendarSummary: object({
    ...counts,
    required: object(counts),
    pending: integer,
    unresolved: integer,
    shortened: integer,
    adherence: nullable(number),
    plannedMinutes: nullable(number),
    actualMinutes: nullable(number),
    resolvedPlannedMinutes: number,
    durationAttainment: nullable(number),
    measuredCompletions: integer,
    specifiedDurations: integer,
    intensity: object({
      easy: intensityBucket,
      moderate: intensityBucket,
      hard: intensityBucket,
      maximal: intensityBucket,
      unspecified: intensityBucket,
    }),
    aerobicMinutes: nullable(number),
    plannedAerobicMinutes: nullable(number),
    plannedRunningMinutes: nullable(number),
    plannedWalkingMinutes: nullable(number),
    plannedContinuousBoutMinutes: nullable(number),
    actualRunningMinutes: nullable(number),
    actualWalkingMinutes: nullable(number),
    actualContinuousBoutMinutes: nullable(number),
    aerobicByModality: { type: "object", additionalProperties: number },
    aerobicCoverage: object({ measured: integer, specified: integer }),
  }),
  CalendarReport: object({
    sessions: array(ref("CalendarSession")),
    summary: ref("CalendarSummary"),
    trainingWeeks: array(ref("CalendarTrainingWeek")),
  }),
  ScheduleTrack: object({
    key: text,
    name: text,
    color: nullable(text),
  }),
  ScheduleCard: object({
    id: text,
    revision: text,
    programId: nullable(text),
    programName: nullable(text),
    scheduledDate: date,
    originalDate: date,
    timezone: text,
    manuallyMoved: boolean,
    status: executionFields.status,
    title: text,
    sessionType: workoutType,
    optional: boolean,
    trainingPeriod: nullable(choice("am", "midday", "pm")),
    plannedDurationMin: duration,
    plannedDurationMax: duration,
    plannedRpeMin: rpe,
    plannedRpeMax: rpe,
    plannedIntensity: nullable(intensity),
    completedDate: nullable(date),
    actualDurationMin: duration,
    sessionRpe: rpe,
    sessionLoad: nullable(number),
    measurementState: nullable(
      choice("complete", "incomplete", "resolved-unavailable", "indeterminate", "not-applicable"),
    ),
    cycleKey: nullable(text),
    tracks: array(ref("ScheduleTrack")),
  }),
  ScheduleRecoveryAssignment: {
    oneOf: [
      object({ state: choice("unassigned") }),
      object({
        state: choice("assigned"),
        occurrenceKey: { ...text, pattern: "^[a-f0-9]{64}$" },
        snapshotHash: { ...text, pattern: "^[a-f0-9]{64}$" },
        title: text,
      }),
    ],
  },
  ScheduleRecoveryActivity: object(
    {
      componentKey: text,
      title: text,
      durationMinutes: { ...integer, minimum: 1, maximum: 1440 },
      instructions: text,
    },
    ["componentKey", "title"],
  ),
  ScheduleRecoverySnapshot: object({
    schemaVersion: choice(1),
    occurrenceKey: { ...text, pattern: "^[a-f0-9]{64}$" },
    snapshotHash: { ...text, pattern: "^[a-f0-9]{64}$" },
    programId: text,
    cycleKey: text,
    day: integer,
    date,
    timezone: text,
    kind: choice("rest", "mixed"),
    protectedRest: boolean,
    protocol: object({
      key: text,
      version: integer,
      contentHash: { ...text, pattern: "^[a-f0-9]{64}$" },
    }),
    title: text,
    purpose: text,
    activities: array(ref("ScheduleRecoveryActivity")),
    assessments: array(text),
  }),
  RecoveryActivityLog: object(
    {
      componentKey: { ...text, pattern: "^recovery:[a-f0-9]{64}$" },
      status: choice("unresolved", "completed_as_prescribed", "modified", "skipped"),
      resolvedAt: nullable(timestamp),
      reason: { ...text, minLength: 1, maxLength: 10000 },
      actualDurationSeconds: { ...integer, minimum: 0, maximum: 86400 },
    },
    ["componentKey", "status", "resolvedAt"],
  ),
  RecoveryLogWrite: object({
    schemaVersion: choice(1),
    occurrenceKey: { ...text, pattern: "^[a-f0-9]{64}$" },
    snapshotHash: { ...text, pattern: "^[a-f0-9]{64}$" },
    date,
    expectedVersion: { ...integer, minimum: 0, maximum: 2147483646 },
    operationId: { ...text, pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$" },
    activities: { ...array(ref("RecoveryActivityLog")), minItems: 1, maxItems: 100 },
    notes: { ...text, maxLength: 10000 },
  }),
  RecoveryLogReceipt: object({
    schemaVersion: choice(1),
    occurrenceKey: { ...text, pattern: "^[a-f0-9]{64}$" },
    snapshotHash: { ...text, pattern: "^[a-f0-9]{64}$" },
    date,
    version: { ...integer, minimum: 1 },
    operationId: text,
    recordedAt: timestamp,
    snapshot: ref("ScheduleRecoverySnapshot"),
    activities: array(ref("RecoveryActivityLog")),
    notes: text,
    contentHash: { ...text, pattern: "^[a-f0-9]{64}$" },
  }),
  RecoveryLogSaveResponse: {
    allOf: [ref("RecoveryLogReceipt"), object({ replayed: boolean })],
  },
  RecoveryLogHistory: object({
    occurrenceKey: { ...text, pattern: "^[a-f0-9]{64}$" },
    latest: nullable(ref("RecoveryLogReceipt")),
    versions: array(ref("RecoveryLogReceipt")),
  }),
  RecoveryLogRange: object({ start: date, end: date, logs: array(ref("RecoveryLogReceipt")) }),
  ScheduleCycleDay: object(
    {
      date,
      day: integer,
      kind: choice("training", "rest", "mixed", "unspecified"),
      protectedRest: boolean,
      recovery: ref("ScheduleRecoveryAssignment"),
    },
    ["date", "day", "kind", "protectedRest"],
  ),
  ScheduleCycleContext: object({
    programId: text,
    programName: text,
    programStatus: choice("draft", "active", "completed", "archived"),
    source: choice("native", "migrated"),
    timezone: text,
    cycleKey: text,
    cycleName: text,
    phaseKey: nullable(text),
    phaseName: nullable(text),
    cycleIndex: integer,
    dayCount: integer,
    startDate: date,
    endDate: date,
    days: array(ref("ScheduleCycleDay")),
  }),
  ScheduleRestDay: object(
    {
      programId: text,
      cycleKey: text,
      cycleName: text,
      date,
      day: integer,
      dayCount: integer,
      protectedRest: boolean,
      recovery: ref("ScheduleRecoveryAssignment"),
    },
    ["programId", "cycleKey", "cycleName", "date", "day", "dayCount", "protectedRest"],
  ),
  ScheduleOverview: object({
    start: date,
    end: date,
    sessions: array(ref("ScheduleCard")),
    cycles: array(ref("ScheduleCycleContext")),
    restDays: array(ref("ScheduleRestDay")),
    unactivated: boolean,
    trainingWeeks: array(ref("CalendarTrainingWeek")),
    summary: ref("CalendarSummary"),
  }),
  SessionId: object({ id: text }),
  MovedSession: object({ id: text, scheduledDate: date }),
};

const calendar = "/api/paideuo/calendar";
const session = calendar + "/sessions/{id}";
const tag = "Calendar and execution";
const forSession = { parameters: [idParameter], errors: [400, 404, 409] };
export const paths = {
  [calendar]: {
    get: operation(
      "listCalendar",
      tag,
      "Read an inclusive calendar range of up to 42 days",
      {
        oneOf: [array(ref("CalendarSession")), ref("CalendarReport")],
      },
      {
        parameters: [...dateRange, parameter("summary", boolean, "query", false)],
        errors: [400],
        description:
          "Set summary=true for sessions, training weeks and compliance totals. Otherwise the response is a bare session array. Use equal start and end dates for a daily read.",
      },
    ),
  },
  [calendar + "/overview"]: {
    get: operation(
      "getScheduleOverview",
      tag,
      "Read a compact schedule for up to 42 inclusive days",
      ref("ScheduleOverview"),
      {
        parameters: dateRange,
        errors: [400, 409],
        headers: noStore,
        description:
          "A display-only snapshot: scheduled cards, date-clipped cycle context, unambiguous rest days and compliance totals from one verified transaction. No component prescriptions, result evidence or execution authority. Use the session detail endpoint with id and scheduledDate when a full prescription or completion is needed.",
      },
    ),
  },
  [calendar + "/recovery/logs"]: {
    get: operation(
      "listRecoveryLogs",
      tag,
      "Read latest recovery activity evidence for up to 42 days",
      ref("RecoveryLogRange"),
      { parameters: dateRange, headers: noStore, errors: [400, 409] },
    ),
    post: operation(
      "saveRecoveryLog",
      tag,
      "Append a recovery activity log or correction",
      ref("RecoveryLogSaveResponse"),
      {
        body: ref("RecoveryLogWrite"),
        headers: noStore,
        errors: [400, 404, 409, 413],
        description:
          "First save verifies the selected published occurrence. Corrections retain the original snapshot; operation retries replay exactly. A missing or unresolved outcome does not imply completion. No workout/check-in writes.",
      },
    ),
  },
  [calendar + "/recovery/{occurrenceKey}/logs"]: {
    get: operation(
      "getRecoveryLog",
      tag,
      "Read immutable recovery log history for an occurrence",
      ref("RecoveryLogHistory"),
      {
        parameters: [parameter("occurrenceKey", { ...text, pattern: "^[a-f0-9]{64}$" })],
        headers: noStore,
        errors: [400, 409],
      },
    ),
  },
  [calendar + "/recovery/{occurrenceKey}"]: {
    get: operation(
      "getScheduleRecovery",
      tag,
      "Read an exact published recovery occurrence snapshot",
      ref("ScheduleRecoverySnapshot"),
      {
        parameters: [
          parameter("occurrenceKey", { ...text, pattern: "^[a-f0-9]{64}$" }),
          parameter("date", date, "query"),
          parameter("snapshotHash", { ...text, pattern: "^[a-f0-9]{64}$" }, "query"),
        ],
        errors: [400, 404, 409],
        headers: noStore,
        description:
          "Use the assigned recovery reference from the selected schedule. Missing or changed content is not unassigned. Never grants workout or recovery execution authority.",
      },
    ),
  },
  [calendar + "/attention"]: {
    get: operation(
      "listAttentionCandidates",
      tag,
      "Read planning attention candidates across program history",
      array(ref("CalendarSession")),
      {
        parameters: [parameter("program", text, "query", false)],
      },
    ),
  },
  [calendar + "/sessions"]: {
    post: operation("createSession", tag, "Create a one-off workout", ref("SessionId"), {
      body: object({
        scheduledDate: date,
        timezone: text,
        operationId: { ...text, format: "uuid" },
        prescription: ref("PrescriptionInput"),
      }),
      errors: [400, 409],
    }),
  },
  [calendar + "/benchmark-setup"]: {
    get: operation(
      "getBenchmarkSetup",
      tag,
      "Read the latest saved cycling benchmark setup",
      nullable(ref("BenchmarkSetup")),
      {
        headers: noStore,
      },
    ),
  },
  [session]: {
    get: operation(
      "getScheduleSession",
      tag,
      "Read full calendar session detail at its scheduled civil date",
      ref("CalendarSession"),
      {
        parameters: [idParameter, parameter("date", date, "query")],
        errors: [400, 404, 409],
        headers: noStore,
        description:
          "Use a card's id and scheduledDate. A moved, deleted or foreign workout is not found. Includes the full canonical prescription and completion evidence; execution and download authorization still use their existing workflows.",
      },
    ),
    patch: operation(
      "moveSession",
      tag,
      "Move a planned session to another date",
      ref("MovedSession"),
      {
        ...forSession,
        errors: [400, 404],
        body: object({ scheduledDate: date, revision: text }),
      },
    ),
    delete: operation(
      "deleteSession",
      tag,
      "Delete a session and its execution data",
      ref("SessionId"),
      {
        ...forSession,
        body: object({ revision: text }),
      },
    ),
  },
  [session + "/prescription"]: {
    patch: operation(
      "editSessionPrescription",
      tag,
      "Replace a planned workout prescription",
      ref("SessionId"),
      {
        ...forSession,
        body: object({ revision: text, prescription: ref("PrescriptionInput") }),
      },
    ),
  },
  [session + "/component-executions"]: {
    patch: operation(
      "correctSessionComponentExecutions",
      tag,
      "Correct recorded component outcomes",
      ref("SessionExecutionState"),
      {
        ...forSession,
        errors: [400, 404, 409, 413],
        body: object({
          revision: text,
          componentExecutions: { ...array(ref("ComponentExecution")), maxItems: 1000 },
        }),
        description:
          "Replace explicit outcomes only, including an empty list to clear. Use componentExecutionRevision for verified native receipts and revision for standalone workouts. Native corrections append immutable history; actuals, timing, and publication authority are unchanged. Retained history without a receipt is read only.",
      },
    ),
  },
  [session + "/execution"]: {
    patch: operation(
      "updateSessionExecution",
      tag,
      "Complete, edit, skip or restore a session",
      ref("SessionExecutionState"),
      {
        ...forSession,
        body: ref("ExecutionUpdate"),
        description:
          "Send the revision from the latest calendar or execution response. A stale change can return 409. Omitted component results, component executions, timing and aerobic measurements preserve saved data on completion edits. Explicit component executions replace the lifecycle list; new completions must include every snapshot key when supplied. Edits may clear the list or declare unresolved. Within a submitted component result, omit strengthSets to preserve its recorded sets or send an empty array to clear them.",
      },
    ),
  },
};
