import {
  array,
  boolean,
  choice,
  date,
  idParameter,
  integer,
  noStore,
  nullable,
  number,
  object,
  operation,
  ref,
  text,
  timestamp,
} from "./shared.mjs";

const source = object({ id: text, platform: text, app: text, device: text }, []);
const coverage = { sampleCount: integer, firstSampleAt: timestamp, lastSampleAt: timestamp };
const series = { ...coverage, source, averageBpm: number, maxBpm: number };
const recording = {
  ...coverage,
  provider: choice("google-health", "health-connect"),
  startedAt: timestamp,
  stoppedAt: timestamp,
  syncedAt: timestamp,
  exerciseId: text,
  stale: boolean,
  sources: array(text),
};
const recordingRequired = Object.keys(recording).filter((name) => name !== "exerciseId");
const instant = { ...text, format: "date-time" };
const exercise = {
  id: text,
  provider: choice("google-health"),
  startedAt: instant,
  endedAt: instant,
  civilStartDate: date,
  startUtcOffsetSeconds: nullable(integer),
  endUtcOffsetSeconds: nullable(integer),
  displayName: text,
  exerciseType: text,
  source,
};
const exerciseChange = { expectedRevision: nullable(text), moveRevision: nullable(text) };
const rangeChange = { basis: ref("RecordingBasis"), revision: nullable(text) };

export const schemas = {
  HealthConnectWindow: object({ startedAt: timestamp, stoppedAt: timestamp }, [
    "startedAt",
    "stoppedAt",
  ]),
  HealthConnectSource: object(
    {
      packageName: text,
      samples: { ...array(ref("HeartRateSample")), maxItems: 15000 },
    },
    ["packageName", "samples"],
  ),
  HealthConnectUpload: object(
    {
      startedAt: timestamp,
      stoppedAt: timestamp,
      sources: { ...array(ref("HealthConnectSource")), minItems: 1, maxItems: 16 },
    },
    ["startedAt", "stoppedAt", "sources"],
  ),
  HealthConnectImportResult: object(
    {
      status: choice("created", "updated", "unchanged"),
      recording: ref("HeartRateRecordingMetadata"),
    },
    ["status", "recording"],
  ),
  HeartRateSample: {
    type: "array",
    minItems: 2,
    maxItems: 2,
    items: number,
    prefixItems: [timestamp, number],
    description: "Two-element array containing Unix milliseconds and beats per minute.",
  },
  HeartRateRecording: object(
    {
      ...recording,
      series: array(ref("HeartRateSeries")),
    },
    [...recordingRequired, "series"],
  ),
  HeartRateSeries: object({ ...series, samples: array(ref("HeartRateSample")) }),
  HeartRateRecordingMetadata: object(
    {
      ...recording,
      series: array(ref("HeartRateSeriesMetadata")),
    },
    [...recordingRequired, "series"],
  ),
  HeartRateSeriesMetadata: object(series),
  HeartRateCheckSummary: object(
    {
      startedAt: timestamp,
      stoppedAt: timestamp,
      exerciseId: text,
      attemptedAt: timestamp,
      outcome: choice(
        "samples_found",
        "empty",
        "reconnect_required",
        "permission_denied",
        "request_failed",
        "incomplete",
        "recording_too_large",
      ),
      lastSuccess: nullable(ref("HeartRateCheckSuccess")),
    },
    ["startedAt", "stoppedAt", "attemptedAt", "outcome", "lastSuccess"],
  ),
  HeartRateCheckSuccess: object({
    completedAt: timestamp,
    sampleCount: integer,
    firstSampleAt: nullable(timestamp),
    lastSampleAt: nullable(timestamp),
    sources: array(text),
  }),
  HeartRateCheck: object({
    available: boolean,
    connected: boolean,
    eligible: boolean,
    nextSyncAt: nullable(timestamp),
    recording: nullable(ref("HeartRateRecordingMetadata")),
    summary: nullable(ref("HeartRateCheckSummary")),
  }),
  LinkedExercise: object(exercise),
  ExerciseCandidate: object({
    ...exercise,
    overlapMs: integer,
    typeAgrees: boolean,
    distance: integer,
    linkedSession: nullable(text),
    linkedTitle: nullable(text),
    linkedRevision: nullable(text),
  }),
  ExerciseLink: object({
    exercise: ref("LinkedExercise"),
    revision: text,
    method: choice("automatic", "confirmed"),
  }),
  ExerciseLinkReview: object(
    {
      link: nullable(ref("ExerciseLink")),
      candidates: array(ref("ExerciseCandidate")),
      timezone: text,
      hasTiming: boolean,
    },
    ["link", "candidates", "timezone"],
  ),
  LinkOrRejectExercise: object(
    {
      ...exerciseChange,
      action: choice("link", "reject"),
      exerciseId: text,
    },
    ["expectedRevision", "action", "exerciseId"],
  ),
  UnlinkExercise: object({ ...exerciseChange, action: choice("unlink") }, [
    "expectedRevision",
    "action",
  ]),
  RecordingBasis: object({
    startedAt: timestamp,
    stoppedAt: timestamp,
    exerciseId: nullable(text),
  }),
  ComponentRange: object({ componentKey: text, startOffsetMs: integer, endOffsetMs: integer }),
  SavedComponentRanges: object({
    basis: ref("RecordingBasis"),
    revision: text,
    ranges: array(ref("ComponentRange")),
    stale: boolean,
  }),
  ComponentRangeState: object({
    basis: ref("RecordingBasis"),
    current: boolean,
    components: array(object({ key: text, name: text })),
    saved: nullable(ref("SavedComponentRanges")),
  }),
  SaveComponentRanges: object({
    ...rangeChange,
    action: choice("save"),
    ranges: { ...array(ref("ComponentRange")), maxItems: 1000 },
  }),
  ResetComponentRanges: object({ ...rangeChange, action: choice("reset") }),
};

const workout = "/api/paideuo/v1/google-health/workouts/{id}";
const localWorkout = "/api/paideuo/v1/health-connect/workouts/{id}";

const tag = "Health recording";
const read = { parameters: [idParameter], headers: noStore, errors: [404] };
const write = { ...read, errors: [400, 404, 409] };
export const paths = {
  [localWorkout + "/window"]: {
    get: operation(
      "getHealthConnectWorkoutWindow",
      tag,
      "Read a completed workout’s authoritative timing window",
      ref("HealthConnectWindow"),
      read,
    ),
  },
  [localWorkout + "/recording"]: {
    post: operation(
      "importHealthConnectRecording",
      tag,
      "Upload a user-approved on-device heart-rate recording",
      ref("HealthConnectImportResult"),
      {
        ...write,
        body: ref("HealthConnectUpload"),
        errors: [400, 404, 409],
      },
    ),
  },
  [workout + "/check"]: {
    get: operation(
      "getHeartRateCheck",
      tag,
      "Read heart-rate sync status and saved recording metadata",
      ref("HeartRateCheck"),
      read,
    ),
    post: operation(
      "syncHeartRateRecording",
      tag,
      "Fetch and save heart rate for a completed workout",
      ref("HeartRateCheck"),
      write,
    ),
  },
  [workout + "/recording"]: {
    get: operation(
      "getHeartRateRecording",
      tag,
      "Read the saved heart-rate recording and time series",
      ref("HeartRateRecording"),
      read,
    ),
    delete: operation(
      "deleteHeartRateRecording",
      tag,
      "Delete the recording and cancel its automatic retry",
      null,
      { ...write, errors: [404, 409] },
    ),
  },
  [workout + "/exercise-link"]: {
    get: operation(
      "reviewExerciseLink",
      tag,
      "Read a workout’s exercise link and matching candidates",
      ref("ExerciseLinkReview"),
      read,
    ),
    post: operation(
      "updateExerciseLink",
      tag,
      "Link, unlink or reject a Google Health exercise",
      null,
      {
        ...write,
        body: { oneOf: [ref("LinkOrRejectExercise"), ref("UnlinkExercise")] },
      },
    ),
  },
  [workout + "/component-ranges"]: {
    get: operation(
      "getComponentRanges",
      tag,
      "Read saved component ranges and recording basis",
      ref("ComponentRangeState"),
      {
        ...read,
        errors: [400, 404],
      },
    ),
    patch: operation(
      "updateComponentRanges",
      tag,
      "Save or reset component ranges for the current recording",
      ref("ComponentRangeState"),
      {
        ...write,
        body: { oneOf: [ref("SaveComponentRanges"), ref("ResetComponentRanges")] },
        description:
          "Ranges are ordered, nonoverlapping offsets in milliseconds within the recording. Send its basis and the saved range revision, or null when no revision exists.",
      },
    ),
  },
};
