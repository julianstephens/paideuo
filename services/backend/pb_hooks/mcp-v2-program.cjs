/* oxlint-disable import/no-commonjs */
// Explicit V2 MCP operations. Never route a V2 graph through V1 block/week tools.
const id = { type: "string", pattern: "^[A-Za-z0-9]{15}$" };
const operationId = {
  type: "string",
  minLength: 1,
  maxLength: 120,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$",
};
const contract = (name, description, properties, required, readOnly) => ({
  name,
  description,
  annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: false },
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});
const uuid = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const uuidSchema = { type: "string", pattern: "^" + uuid + "$" };
const previewHash = { type: "string", pattern: "^[a-f0-9]{64}$" };
const editOperation = (prefix) => ({ type: "string", pattern: "^" + prefix + ":" + uuid + "$" });
const cycleKey = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" };
const dayIndex = { type: "integer", minimum: 1, maximum: 365 };
const day = {
  type: "object",
  properties: {
    dayIndex,
    kind: { type: "string", enum: ["training", "mixed", "rest"] },
    protectedRest: { type: "boolean" },
  },
  required: ["dayIndex", "kind", "protectedRest"],
  additionalProperties: false,
};
const workout = {
  type: "object",
  properties: {
    key: { type: "string", pattern: "^session-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" },
    type: { type: "string", const: "workout" },
    title: { type: "string", minLength: 1, maxLength: 100 },
    notes: { type: "string", maxLength: 1000 },
  },
  required: ["key", "type", "title", "notes"],
  additionalProperties: false,
};
// One descriptor drives discovery, scope gates and dispatch. Every operation
// delegates to the same owner-scoped handler used by the web REST routes.
const authoring = new Map();
const add = (name, description, properties, required, readOnly, hook, action) => {
  authoring.set(name, {
    tool: contract(name, description, properties, required, readOnly),
    hook,
    action,
  });
};
add(
  "create_native_program",
  "Create a training program with a repeated arbitrary-length microcycle and schedule anchor. Returns its ID; no sessions are scheduled.",
  {
    name: { type: "string", minLength: 1, maxLength: 100 },
    objective: { type: "string", maxLength: 10000 },
    startLocalDate: { type: "string", format: "date" },
    timezone: { type: "string", minLength: 1, maxLength: 100 },
    microcycleDays: { type: "integer", minimum: 1, maximum: 365 },
    repeatCount: { type: "integer", minimum: 1, maximum: 520 },
    operationId: uuidSchema,
  },
  ["name", "startLocalDate", "timezone", "microcycleDays", "repeatCount", "operationId"],
  false,
  "program-model-v2-native-create.cjs",
  "create",
);
add(
  "delete_unpublished_program",
  "Permanently delete an owned unpublished native draft and its authored plan. Published or staged evidence is protected.",
  { programId: id, confirm: { type: "boolean", const: true } },
  ["programId", "confirm"],
  false,
  "program-model-v2-lifecycle.cjs",
  "deleteDraft",
);
add(
  "preview_program_termination",
  "Review ending an active native program early. Only future uncompleted sessions are withdrawn; unreconciled downloaded sessions block termination.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-program-termination.cjs",
  "preview",
);
add(
  "terminate_native_program",
  "End a verified native program early with an exact confirmation preview. Preserve all historical evidence and withdraw future uncompleted sessions atomically.",
  {
    programId: id,
    confirm: { type: "boolean", const: true },
    operationId: uuidSchema,
    previewHash,
  },
  ["programId", "confirm", "operationId", "previewHash"],
  false,
  "program-model-v2-program-termination.cjs",
  "terminate",
);
add(
  "preview_program_reuse",
  "Read the current verified native authored plan and its reuse basis. No execution history is copied.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-program-reuse.cjs",
  "preview",
);
add(
  "reuse_native_program",
  "Create an independent unpublished program from a verified native source plan. Copy relative structure and prescriptions, not dated goals, publications or execution history.",
  {
    programId: id,
    name: { type: "string", minLength: 1, maxLength: 100 },
    objective: { type: "string", maxLength: 10000 },
    startLocalDate: { type: "string", format: "date" },
    timezone: { type: "string", minLength: 1, maxLength: 100 },
    operationId: uuidSchema,
    expectedBasisHash: previewHash,
  },
  ["programId", "name", "startLocalDate", "timezone", "operationId", "expectedBasisHash"],
  false,
  "program-model-v2-program-reuse.cjs",
  "reuse",
);
add(
  "preview_program_completion",
  "Inspect completion eligibility and counts for a verified native publication. No evidence is changed.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-lifecycle.cjs",
  "previewCompletion",
);
add(
  "complete_native_program",
  "Explicitly close a verified active native program with no future scheduled sessions. Preserve all sealed assignments and historical evidence.",
  {
    programId: id,
    confirm: { type: "boolean", const: true },
    expectedAuthorityVersion: { type: "integer", minimum: 1 },
    expectedBasisHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
  },
  ["programId", "confirm", "expectedAuthorityVersion", "expectedBasisHash"],
  false,
  "program-model-v2-lifecycle.cjs",
  "completeNative",
);
add(
  "get_published_program_workspace",
  "Read verified published microcycle boundaries and sealed session assignments.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-published-workspace.cjs",
  "read",
);
add(
  "get_program_schedule_anchor",
  "Read the owned program's authoritative dates, timezone and anchor revision.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-anchor.cjs",
  "read",
);
add(
  "preview_program_activation",
  "Review the exact sealed publication and runtime compatibility without activating it.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-native-activation.cjs",
  "previewRuntime",
);
add(
  "confirm_program_activation",
  "Activate a compatible sealed publication using its reviewed basis hash and stable operation ID. Does not modify existing execution identities.",
  {
    programId: id,
    operationId,
    expectedBasisHash: previewHash,
    expectedAuthorityVersion: { type: "integer", const: 0 },
  },
  ["programId", "operationId", "expectedBasisHash", "expectedAuthorityVersion"],
  false,
  "program-model-v2-native-activation.cjs",
  "confirmRuntime",
);
const executionOperations = new Set([
  "get_v2_runtime_access",
  "download_v2_workouts",
  "submit_v2_workout_completion",
  "record_v2_download_authority",
  "release_v2_download_authority",
]);
add(
  "get_v2_runtime_access",
  "Check the current execution authority and completed execution identities for an owned program.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-runtime.cjs",
  "get",
);
add(
  "download_v2_workouts",
  "Read sealed published execution snapshots and their hashes. Check runtime access separately before executing.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-published-consumer.cjs",
  "read",
);
add(
  "submit_v2_workout_completion",
  "Submit real member-attributed completion evidence for an authorized published workout. Preserve the original attempt and operation IDs on retry; the server verifies the seal, result hashes and receipt.",
  { programId: id, executionId: id, attempt: { type: "object", additionalProperties: true } },
  ["programId", "executionId", "attempt"],
  false,
  "program-model-v2-execution-results.cjs",
  "submit",
);
const revisionCommand = {
  type: "object",
  additionalProperties: true,
  properties: {
    commandId: operationId,
    kind: {
      type: "string",
      enum: [
        "move",
        "postpone",
        "skip",
        "insert",
        "replace-prescription",
        "edit-source",
        "resize-cycle",
        "compensate",
      ],
    },
    scope: {
      type: "string",
      enum: ["contribution", "occurrence", "source-prescription", "cycle"],
    },
  },
  required: ["commandId", "kind", "scope"],
};
add(
  "list_program_revisions",
  "List authoritative successor publication revisions and receipt identities for review or compensation.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-successor-revision.cjs",
  "list",
);
add(
  "list_program_schedule_drafts",
  "List saved schedule revision commands, including stale historical snapshots. No publication is changed.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-schedule-drafts.cjs",
  "list",
);
add(
  "save_program_schedule_draft",
  "Save exact commands against the current selected authority without publishing. Resume current drafts with a fresh preview; stale drafts are inspection only.",
  {
    programId: id,
    operationId,
    commands: { type: "array", minItems: 1, maxItems: 100, items: revisionCommand },
    expectedPublicationVersion: { type: "integer", minimum: 1 },
    expectedAuthorityBasis: previewHash,
  },
  ["programId", "operationId", "commands", "expectedPublicationVersion", "expectedAuthorityBasis"],
  false,
  "program-model-v2-schedule-drafts.cjs",
  "save",
);
add(
  "preview_program_revision",
  "Preview an exact active-program command set without changing current authority. Hard conflicts require an explicitly revised command set and a fresh preview.",
  {
    programId: id,
    commands: { type: "array", minItems: 1, maxItems: 100, items: revisionCommand },
    expectedPublicationVersion: { type: "integer", minimum: 1 },
    expectedAuthorityBasis: previewHash,
  },
  ["programId", "commands", "expectedPublicationVersion", "expectedAuthorityBasis"],
  true,
  "program-model-v2-successor-revision.cjs",
  "preview",
);
add(
  "commit_program_revision",
  "Commit the complete exact reviewed command set atomically. Never removes blocked commands implicitly.",
  {
    programId: id,
    operationId,
    previewId: { type: "string", minLength: 1 },
    previewHash,
    expectedPublicationVersion: { type: "integer", minimum: 1 },
    expectedAuthorityBasis: previewHash,
    commands: { type: "array", minItems: 1, maxItems: 100, items: revisionCommand },
  },
  [
    "programId",
    "operationId",
    "previewId",
    "previewHash",
    "expectedPublicationVersion",
    "expectedAuthorityBasis",
    "commands",
  ],
  false,
  "program-model-v2-successor-revision.cjs",
  "commit",
);
const downloadIdentity = {
  operationId,
  deviceKey: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$" },
  executionId: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$" },
  publicationVersion: { type: "integer", minimum: 1 },
  snapshotHash: previewHash,
};
add(
  "record_v2_download_authority",
  "Record that a device durably downloaded one exact selected execution seal. Replays are idempotent.",
  { programId: id, ...downloadIdentity },
  ["programId", "operationId", "deviceKey", "executionId", "publicationVersion", "snapshotHash"],
  false,
  "program-model-v2-download-authority.cjs",
  "download",
);
add(
  "release_v2_download_authority",
  "Release one unused exact downloaded execution after the device durably proves no active or pending local attempt. A timeout is not accepted.",
  {
    programId: id,
    ...downloadIdentity,
    downloadSequence: { type: "integer", minimum: 1 },
  },
  [
    "programId",
    "operationId",
    "deviceKey",
    "executionId",
    "publicationVersion",
    "snapshotHash",
    "downloadSequence",
  ],
  false,
  "program-model-v2-download-authority.cjs",
  "release",
);
const pair = (suffix, description, properties, required, prefix, hook) => {
  add(
    "preview_program_" + suffix,
    "Compatibility authoring before selection of a canonical structural draft. Prefer get_program_structural_revision and save_program_structural_draft. " +
      description +
      " Preview only; return the canonical command and preview hash.",
    { programId: id, ...properties },
    ["programId", ...required],
    true,
    hook,
    "preview",
  );
  add(
    "confirm_program_" + suffix,
    "Compatibility authoring before selection of a canonical structural draft. Prefer commit_program_structural_revision. Confirm the exact reviewed " +
      suffix.replaceAll("_", " ") +
      " preview using its canonical command, preview hash and stable operation ID. Retry unchanged after an uncertain outcome.",
    { programId: id, ...properties, previewHash, operationId: editOperation(prefix) },
    ["programId", ...required, "previewHash", "operationId"],
    false,
    hook,
    "confirm",
  );
};
add(
  "create_program_details",
  "Create a draft with program details only; append named mesocycles separately.",
  {
    name: { type: "string", minLength: 1, maxLength: 100 },
    objective: { type: "string", maxLength: 10000 },
    startLocalDate: { type: "string", format: "date" },
    timezone: { type: "string", minLength: 1, maxLength: 100 },
    operationId: uuidSchema,
  },
  ["name", "startLocalDate", "timezone", "operationId"],
  false,
  "program-model-v2-phase-plan.cjs",
  "create",
);
add(
  "get_program_phase_plan",
  "Read the compatibility phased draft before selection of a canonical structural draft. Use get_program_structural_revision for the current canonical graph.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-phase-plan.cjs",
  "read",
);
add(
  "preview_program_phase_schedule",
  "Review one cycle of the saved native draft calendar and publication blockers. This does not stage, publish or activate workouts.",
  { programId: id, cycleIndex: { type: "integer", minimum: 1, maximum: 520 } },
  ["programId", "cycleIndex"],
  true,
  "program-model-v2-phase-plan.cjs",
  "previewSchedule",
);
add(
  "confirm_program_phase_publication",
  "Publish the complete saved canonical or phased fixed-day draft as immutable workout snapshots; does not activate execution.",
  { programId: id, expectedPreviewHash: previewHash, operationId: editOperation("phase-publish") },
  ["programId", "expectedPreviewHash", "operationId"],
  false,
  "program-model-v2-phase-publication.cjs",
  "confirm",
);
pair(
  "mesocycle",
  "Append an independent named phase after the current draft horizon.",
  {
    name: { type: "string", minLength: 1, maxLength: 100 },
    microcycleDays: { type: "integer", minimum: 1, maximum: 365 },
    repeatCount: { type: "integer", minimum: 1, maximum: 520 },
    startingPattern: {
      type: "string",
      enum: require("./phase-starting-patterns.cjs").startingPatternIds,
      description: "Length-aware editable day-type preset; empty is always available.",
    },
  },
  ["name", "microcycleDays", "repeatCount", "startingPattern"],
  "phase-append",
  "program-model-v2-phase-plan.cjs",
);
const phaseDuration = { type: "integer", minimum: 1, maximum: 1440 };
const phaseWorkout = {
  ...workout,
  properties: {
    ...workout.properties,
    priority: { type: "string", enum: ["required", "optional"] },
    sessionType: {
      type: "string",
      enum: ["climbing", "strength", "conditioning", "mobility", "other"],
    },
    trainingPeriod: {
      type: "string",
      enum: ["am", "midday", "pm"],
      description: "Optional local training period; omit for flexible scheduling.",
    },
    durationMinutes: phaseDuration,
    durationMaxMinutes: {
      ...phaseDuration,
      type: ["integer", "null"],
      description: "Omit for fixed duration; null for minimum only.",
    },
    plannedIntensity: { type: "string", enum: ["easy", "moderate", "hard", "maximal"] },
    plannedRpeMin: { type: "number", minimum: 1, maximum: 10 },
    plannedRpeMax: { type: "number", minimum: 1, maximum: 10 },
    requiredMeasurements: {
      type: "array",
      uniqueItems: true,
      items: { type: "string", enum: ["duration", "rpe"] },
    },
    components: {
      type: "array",
      maxItems: 24,
      description:
        "Ordered authored components; exercise references and targets are validated before publication.",
      items: {
        type: "object",
        properties: {
          key: { type: "string", pattern: "^component-" + uuid + "$" },
          title: { type: "string", minLength: 1, maxLength: 100 },
          durationMinutes: phaseDuration,
          durationMaxMinutes: { ...phaseDuration, type: ["integer", "null"] },
          routine: {
            type: "object",
            additionalProperties: false,
            description:
              "Independent routine placement; use fresh id per insertion, the same name throughout, and contiguous components in consecutive round order starting at 1.",
            properties: {
              id: { type: "string", minLength: 1, maxLength: 200 },
              name: { type: "string", minLength: 1, maxLength: 200 },
              round: { type: "integer", minimum: 1, maximum: 99 },
            },
            required: ["id", "name", "round"],
          },
          exerciseId: { type: "string", pattern: "^[a-z0-9]{15}$" },
          classification: {
            type: "string",
            enum: ["strength", "movement", "aerobic", "mobility", "other"],
          },
          instructions: { type: "string", maxLength: 10000 },
          optional: { type: "boolean" },
          samplingProtocol: {
            ...require("./aerobic-measurements.cjs").protocolSchema,
            type: "object",
            description:
              "Optional aerobic-only sampling protocol; cue measurements must match the protocol.",
          },
          targets: {
            type: "object",
            additionalProperties: false,
            properties: {
              sets: { type: "integer", minimum: 1, maximum: 1000 },
              reps: { type: "string", minLength: 1, maxLength: 100 },
              load: {
                type: "object",
                additionalProperties: false,
                required: ["value", "unit"],
                properties: {
                  value: { type: "number", minimum: 0, maximum: 10000 },
                  unit: { type: "string", enum: ["kg", "lb"] },
                },
              },
              repetitions: {
                type: "integer",
                minimum: 1,
                maximum: 360,
                description:
                  "Repeated work/rest mode; omit with segments. Cycling intervals allow at most four work bouts.",
              },
              segments: {
                type: "array",
                minItems: 1,
                maxItems: 100,
                description:
                  "Complete ordered interval timeline; omit repetitions, work_seconds and rest_seconds.",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["type", "duration_seconds"],
                  properties: {
                    type: { enum: ["warmup", "work", "recovery", "cooldown"] },
                    duration_seconds: { type: "integer", minimum: 1, maximum: 86400 },
                    modality: { enum: ["running", "walking"] },
                  },
                },
              },
              intensity: {
                type: "object",
                additionalProperties: false,
                required: ["scale"],
                properties: {
                  scale: { const: "RPE" },
                  value: { type: "number", minimum: 1, maximum: 10 },
                  min: { type: "number", minimum: 1, maximum: 10 },
                  max: { type: "number", minimum: 1, maximum: 10 },
                },
              },
              grade: {
                type: "object",
                additionalProperties: false,
                minProperties: 1,
                properties: {
                  min: { type: "string", maxLength: 64 },
                  max: { type: "string", maxLength: 64 },
                },
              },
              angle_degrees: { type: "number", minimum: 0, maximum: 180 },
              climbing: require("./program-model-v2-climbing-prescription.cjs").schema,
              work_seconds: { type: "integer", minimum: 1, maximum: 86400 },
              rest_seconds: { type: "integer", minimum: 0, maximum: 86400 },
              requiredMeasurements: {
                type: "array",
                uniqueItems: true,
                items: {
                  type: "string",
                  enum: ["duration", "sets", "reps", "load", "rpe", "aerobicWatts", "aerobicTalk"],
                },
              },
            },
          },
        },
        required: ["key", "title"],
        additionalProperties: false,
      },
    },
  },
};
const phasePattern = {
  phaseKey: cycleKey,
  trackOrder: {
    type: "array",
    maxItems: 24,
    uniqueItems: true,
    items: cycleKey,
    description:
      "Optional presentation order: every track key exactly once. Omit to retain saved ordering.",
  },
  days: {
    type: "array",
    maxItems: 365,
    items: {
      type: "object",
      properties: {
        ...day.properties,
        workouts: { type: "array", maxItems: 12, items: phaseWorkout },
      },
      required: ["dayIndex", "kind", "protectedRest", "workouts"],
      additionalProperties: false,
    },
  },
  tracks: {
    type: "array",
    maxItems: 24,
    items: {
      type: "object",
      properties: {
        key: cycleKey,
        name: { type: "string", minLength: 1, maxLength: 100 },
        workoutKeys: { type: "array", items: workout.properties.key },
        repeatAssignments: {
          type: "array",
          items: {
            type: "object",
            properties: {
              workoutKey: workout.properties.key,
              ordinals: {
                type: "array",
                minItems: 1,
                items: { type: "integer", minimum: 1, maximum: 520 },
              },
            },
            required: ["workoutKey", "ordinals"],
            additionalProperties: false,
          },
        },
      },
      required: ["key", "name", "workoutKeys"],
      additionalProperties: false,
    },
  },
};
add(
  "preview_program_phase_pattern",
  "Compatibility authoring before selection of a canonical structural draft. Prefer save_program_structural_draft. Preview the complete day, session and track pattern for one phase.",
  { programId: id, ...phasePattern },
  ["programId", "phaseKey", "days", "tracks"],
  true,
  "program-model-v2-phase-plan.cjs",
  "previewPattern",
);
add(
  "confirm_program_phase_pattern",
  "Compatibility authoring before selection of a canonical structural draft. Prefer commit_program_structural_revision. Save the exact reviewed phase pattern atomically. Omitted days or tracks are removed only from this phase.",
  { programId: id, ...phasePattern, previewHash, operationId: editOperation("phase-pattern") },
  ["programId", "phaseKey", "days", "tracks", "previewHash", "operationId"],
  false,
  "program-model-v2-phase-plan.cjs",
  "confirmPattern",
);
pair(
  "cycle_structure",
  "Add equal-length containing mesocycles before the first relative-day edit. Optional microcyclesPerMesocycle must divide the total repeats exactly; omission creates one mesocycle.",
  {
    mesocycleKey: cycleKey,
    macrocycleKey: { anyOf: [cycleKey, { type: "null" }] },
    microcyclesPerMesocycle: { type: "integer", minimum: 1, maximum: 520 },
  },
  ["mesocycleKey"],
  "hierarchy",
  "program-model-v2-cycle-structure.cjs",
);
pair(
  "relative_days",
  "Replace the complete classified day pattern for every repeat of the microcycle; omitted days are unspecified. Protected rest is valid only for rest days.",
  { cycleKey, days: { type: "array", maxItems: 365, items: day } },
  ["cycleKey", "days"],
  "relative-days",
  "program-model-v2-relative-day-authoring.cjs",
);
pair(
  "workouts",
  "Replace the ordered draft workout intentions on one training or mixed day. Preserve keys when editing; send an empty list to clear. Unbound intentions are not executable.",
  { cycleKey, dayIndex, workouts: { type: "array", maxItems: 12, items: workout } },
  ["cycleKey", "dayIndex", "workouts"],
  "workouts",
  "program-model-v2-workout-authoring.cjs",
);
pair(
  "tracks",
  "Replace the complete set of named cycle-relative tracks and explicit workout assignments. Tracks may be empty. Optional dayEdit replaces one classified day’s ordered workouts atomically with the track assignments. Optional repeatAssignments select nonempty microcycle ordinals per bound workout; omission means all repeats. No contributions or sessions are generated.",
  {
    cycleKey,
    dayEdit: {
      type: "object",
      properties: { dayIndex, workouts: { type: "array", maxItems: 12, items: workout } },
      required: ["dayIndex", "workouts"],
      additionalProperties: false,
    },
    tracks: {
      type: "array",
      maxItems: 24,
      items: {
        type: "object",
        properties: {
          key: { type: "string", pattern: "^track-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" },
          name: { type: "string", minLength: 1, maxLength: 100 },
          workoutKeys: {
            type: "array",
            minItems: 0,
            maxItems: 4380,
            uniqueItems: true,
            items: workout.properties.key,
          },
          repeatAssignments: {
            type: "array",
            minItems: 1,
            maxItems: 4380,
            items: {
              type: "object",
              properties: {
                workoutKey: workout.properties.key,
                ordinals: {
                  type: "array",
                  minItems: 1,
                  maxItems: 520,
                  uniqueItems: true,
                  items: { type: "integer", minimum: 1, maximum: 520 },
                },
              },
              required: ["workoutKey", "ordinals"],
              additionalProperties: false,
            },
          },
        },
        required: ["key", "name", "workoutKeys"],
        additionalProperties: false,
      },
    },
  },
  ["cycleKey", "tracks"],
  "tracks",
  "program-model-v2-track-authoring.cjs",
);
const transferDocument = {
  type: "object",
  additionalProperties: false,
  required: [
    "schemaVersion",
    "kind",
    "sourceProgramKey",
    "initialModel",
    "anchor",
    "receipts",
    "finalPlacements",
    "transferHash",
  ],
  properties: {
    schemaVersion: { type: "integer", const: 2 },
    kind: { type: "string", const: "v2_program_revision_transfer" },
    sourceProgramKey: operationId,
    initialModel: { type: "object", additionalProperties: true },
    anchor: { type: ["object", "null"] },
    receipts: { type: "array", items: { type: "object" } },
    finalPlacements: { type: "array", items: { type: "object" } },
    configuration: {
      type: "object",
      additionalProperties: false,
      required: ["availability", "compositionBindings"],
      properties: {
        availability: { type: ["object", "null"] },
        compositionBindings: { type: ["array", "null"], items: { type: "object" } },
      },
    },
    phasePlan: {
      type: "object",
      additionalProperties: false,
      required: ["details", "edits"],
      properties: {
        details: { type: "object" },
        edits: { type: "array", items: { type: "object" } },
      },
    },
    transferHash: previewHash,
  },
};
// Typed canonical graph root; nested records use the same logical graph validator
// and prescription contract as the REST handler.
const structuralGraph = {
  type: "object",
  additionalProperties: false,
  required: [
    "modelVersion",
    "programKey",
    "timezone",
    "cycles",
    "instances",
    "relativeDays",
    "tracks",
    "contributions",
  ],
  properties: {
    modelVersion: { type: "integer", const: 2 },
    programKey: id,
    timezone: { type: "string" },
    cycles: { type: "array", items: { type: "object" } },
    instances: { type: "array", items: { type: "object" } },
    relativeDays: { type: "array", items: { type: "object" } },
    tracks: { type: "array", items: { type: "object" } },
    contributions: { type: "array", maxItems: 0 },
    planning: {
      type: "object",
      additionalProperties: false,
      description:
        "Optional planning graph. Track phase bindings map stable program tracks to mesocycle-local tracks. Prescription links pin exact reusable versions; placements reserve civil-day availability.",
      properties: {
        ...Object.fromEntries(
          [
            "trackPhaseBindings",
            "goalBindings",
            "dayPolicies",
            "placements",
            "prescriptionLinks",
          ].map((key) => [key, { type: "array", items: { type: "object" } }]),
        ),
        trainingTracks: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["key", "name"],
            properties: {
              key: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$" },
              name: { type: "string", minLength: 1, maxLength: 200 },
              objective: { type: "string", minLength: 1, maxLength: 2000 },
              color: {
                type: "string",
                enum: ["teal", "indigo", "amber", "violet", "green", "neutral"],
              },
              defaultPriority: {
                type: "string",
                enum: ["required", "optional"],
                description:
                  "Authoring default for new sessions. Set a new assignment prescription's optional field to match unless the athlete chooses an override. Never modify existing assignments to enforce a default.",
              },
            },
          },
        },
      },
    },
  },
};
add(
  "get_athlete_planning_workspace",
  "Read all owned reusable session prescription, training goal, tentative season plan, recovery protocol and progression rule versions. Latest versions never rewrite pinned program references.",
  {},
  [],
  true,
  "program-model-v2-planning-library.cjs",
  "get",
);
add(
  "save_athlete_planning_entity",
  "Append an owned planning entity version. Supply expectedVersion 0 to create; use the latest version to edit. Session payload contains title, status and full canonical prescription. Goal payload contains title, category, targetDate, target, status and evidenceReferences. Season entries contain title, kind, startLocalDate, endLocalDate and status. Recovery protocols contain title, purpose, status, activities and assessments. Progression rules contain title, programId, status (active/archived), metric (component: exerciseId/field/unit; performance: metricDefinitionId/fieldKey/unit), criterion (comparison: at_least/at_most/equal; threshold; aggregation: all/mean/latest; minimumSamples), recommendation (scope: occurrence/source-prescription/cycle/program; action: increase/decrease/maintain/substitute/recover; description). They never automatically change a program. Use key/version/contentHash from the result to pin exact references. Archive by appending a version with archived status.",
  {
    kind: {
      type: "string",
      enum: [
        "sessionPrescription",
        "trainingGoal",
        "seasonPlanEntry",
        "recoveryProtocol",
        "progressionRule",
      ],
    },
    key: operationId,
    expectedVersion: { type: "integer", minimum: 0, maximum: 2147483646 },
    operationId,
    payload: { type: "object" },
  },
  ["kind", "key", "expectedVersion", "operationId", "payload"],
  false,
  "program-model-v2-planning-library.cjs",
  "save",
);
add(
  "get_program_structural_revision",
  "Read the canonical unpublished or selected authoring graph, versioned anchor and saved structural drafts. Publication version 0 is unpublished.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-structural-revision.cjs",
  "get",
);
add(
  "save_program_structural_draft",
  "Save an immutable draft from a complete canonical fixed-day graph. For publication version 0, effectiveLocalDate is the proposed program start; otherwise it is a future microcycle boundary. Does not change authority.",
  {
    programId: id,
    operationId,
    expectedPublicationVersion: { type: "integer", minimum: 0 },
    expectedAuthorityBasis: previewHash,
    effectiveLocalDate: { type: "string", format: "date" },
    model: structuralGraph,
  },
  [
    "programId",
    "operationId",
    "expectedPublicationVersion",
    "expectedAuthorityBasis",
    "effectiveLocalDate",
    "model",
  ],
  false,
  "program-model-v2-structural-revision.cjs",
  "save",
);
add(
  "preview_program_structural_revision",
  "Preview a saved structural draft. Unpublished graph changes can be committed with publication blockers; selected revisions must preserve protected execution.",
  { programId: id, draftId: id },
  ["programId", "draftId"],
  true,
  "program-model-v2-structural-revision.cjs",
  "preview",
);
add(
  "commit_program_structural_revision",
  "Atomically commit an exact structural preview. Version 0 commits only the unpublished graph; selected revisions preserve historical and protected execution evidence.",
  { programId: id, draftId: id, operationId, previewId: { type: "string" }, previewHash },
  ["programId", "draftId", "operationId", "previewId", "previewHash"],
  false,
  "program-model-v2-structural-revision.cjs",
  "commit",
);
const reviewRef = {
  type: "object",
  additionalProperties: false,
  required: ["key", "version", "contentHash"],
  properties: {
    key: operationId,
    version: { type: "integer", minimum: 1 },
    contentHash: previewHash,
  },
};
const canonicalReferenceGroups = {
  exercises: id,
  sessionPrescriptions: reviewRef,
  trainingGoals: reviewRef,
  recoveryProtocols: reviewRef,
};
const canonicalObject = (properties) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
const canonicalReferences = (mapping) =>
  canonicalObject(
    Object.fromEntries(
      Object.entries(canonicalReferenceGroups).map(([key, value]) => [
        key,
        {
          type: "array",
          items: mapping ? canonicalObject({ source: value, target: value }) : value,
        },
      ]),
    ),
  );
const canonicalDocument = canonicalObject({
  schemaVersion: { type: "integer", const: 1 },
  kind: { type: "string", const: "v2_canonical_draft_transfer" },
  metadata: canonicalObject({
    name: { type: "string", maxLength: 200 },
    objective: { type: "string", maxLength: 10000 },
    description: { type: "string", maxLength: 10000 },
  }),
  anchor: canonicalObject({
    startLocalDate: { type: "string", format: "date" },
    endLocalDate: { type: ["string", "null"], format: "date" },
    timezone: { type: "string" },
  }),
  model: structuralGraph,
  references: canonicalReferences(false),
  transferHash: previewHash,
});
add(
  "export_v2_canonical_draft",
  "Export the committed native canonical unpublished plan, including stable programming keys, exact private reference manifest and hash. Saved uncommitted proposals, publication and execution evidence are not included.",
  { programId: id },
  ["programId"],
  true,
  "program-model-v2-canonical-transfer.cjs",
  "exportTransfer",
);
add(
  "import_v2_canonical_draft",
  "Create an independent unpublished native draft from a canonical transfer document. Choose a unique name and stable UUID; explicitly map every listed exercise and exact planning version to an owned destination (identity mappings are permitted). Does not publish or copy evidence.",
  {
    name: { type: "string", minLength: 1, maxLength: 100 },
    operationId: uuidSchema,
    document: canonicalDocument,
    mappings: canonicalReferences(true),
  },
  ["name", "operationId", "document", "mappings"],
  false,
  "program-model-v2-canonical-transfer.cjs",
  "importTransfer",
);
const period = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["kind"],
      properties: { kind: { const: "program" } },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "weekStart"],
      properties: {
        kind: { const: "calendarWeek" },
        weekStart: { type: "string", format: "date" },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "cycleInstanceKey"],
      properties: {
        kind: { enum: ["microcycle", "mesocycle"] },
        cycleInstanceKey: { type: "string", minLength: 1 },
      },
    },
  ],
};
const reviewVersion = { type: "integer", minimum: 0, maximum: 2147483646 };
const reviewText = { type: "string", maxLength: 10000 };
const reviewNotes = {
  type: "object",
  additionalProperties: false,
  required: ["worked", "didNotWork", "recoveryObservations", "adjustments"],
  properties: Object.fromEntries(
    ["worked", "didNotWork", "recoveryObservations", "adjustments"].map((key) => [key, reviewText]),
  ),
};
const reviewHook = "program-model-v2-period-reviews.cjs";
const goalHook = "program-model-v2-goal-assessments.cjs";
add(
  "list_training_period_reviews",
  "List reviewable selected V2 periods, immutable saved review versions and review decisions.",
  { programId: id },
  ["programId"],
  true,
  reviewHook,
  "list",
);
add(
  "preview_training_period_review",
  "Read server-derived review totals, evidence fingerprint and progression recommendations for a selected calendar week, microcycle, mesocycle or program. No writes.",
  { programId: id, period },
  ["programId", "period"],
  true,
  reviewHook,
  "preview",
);
add(
  "save_training_period_review",
  "Save athlete notes and the exact reviewed evidence manifest. expectedVersion 0 creates the first version. Does not revise the program.",
  {
    programId: id,
    period,
    expectedVersion: reviewVersion,
    expectedEvidenceHash: previewHash,
    operationId,
    notes: reviewNotes,
  },
  ["programId", "period", "expectedVersion", "expectedEvidenceHash", "operationId", "notes"],
  false,
  reviewHook,
  "save",
);
add(
  "propose_review_decision",
  "Propose an exact occurrence command set or saved structural draft from the latest reviewed evidence. Optionally identify an eligible progression rule version. Does not publish changes.",
  {
    programId: id,
    key: operationId,
    expectedVersion: { const: 0 },
    operationId,
    review: reviewRef,
    interpretation: reviewText,
    progressionRule: reviewRef,
    proposal: {
      oneOf: [
        {
          type: "object",
          additionalProperties: false,
          required: ["kind", "commands"],
          properties: {
            kind: { const: "occurrence" },
            commands: { type: "array", minItems: 1, maxItems: 100, items: revisionCommand },
          },
        },
        {
          type: "object",
          additionalProperties: false,
          required: ["kind", "draftId"],
          properties: { kind: { const: "structural" }, draftId: id },
        },
      ],
    },
  },
  ["programId", "key", "expectedVersion", "operationId", "review", "interpretation", "proposal"],
  false,
  reviewHook,
  "propose",
);
const decisionInput = {
  programId: id,
  key: operationId,
  expectedVersion: reviewVersion,
  operationId,
  decision: reviewRef,
};
add(
  "apply_review_decision",
  "Explicitly approve and atomically apply the exact proposed revision. Stale evidence, changed authority and protected workouts block application.",
  { ...decisionInput, confirm: { const: true } },
  [...Object.keys(decisionInput), "confirm"],
  false,
  reviewHook,
  "apply",
);
add(
  "dismiss_review_decision",
  "Record dismissal of an exact proposed decision without changing any prescription or publication.",
  { ...decisionInput, reason: { type: "string", maxLength: 2000 } },
  [...Object.keys(decisionInput), "reason"],
  false,
  reviewHook,
  "dismiss",
);
add(
  "list_goal_assessments",
  "Read the immutable longitudinal goal assessment history, including exact goal versions and reviewed measurement revisions.",
  {},
  [],
  true,
  goalHook,
  "list",
);
add(
  "preview_goal_assessment",
  "Evaluate an exact goal version from owned performance observations. Manual goals require athlete attestation; no status or program is rewritten.",
  { goal: reviewRef },
  ["goal"],
  true,
  goalHook,
  "preview",
);
add(
  "save_goal_assessment",
  "Record a reviewed goal evidence assessment. Supply the exact preview evidence hash and assessment version. Manual goals require attestation; numeric metric goals use recorded values.",
  {
    goal: reviewRef,
    expectedVersion: reviewVersion,
    expectedEvidenceHash: previewHash,
    operationId,
    interpretation: reviewText,
    attestation: { enum: ["achieved", "not_achieved", "uncertain"] },
    reviewReferences: { type: "array", maxItems: 100, items: reviewRef },
  },
  ["goal", "expectedVersion", "expectedEvidenceHash", "operationId", "interpretation"],
  false,
  goalHook,
  "save",
);
add(
  "get_legacy_retirement_status",
  "Read owned programs' legacy retirement status, residual legacy records, standalone workout dependencies and canonical structural authoring guidance. Never deletes or migrates data.",
  {},
  [],
  true,
  "program-model-v2-legacy-retirement.cjs",
  "read",
);
const tools = [
  ...Array.from(authoring.values(), (entry) => entry.tool),
  contract(
    "get_v2_program_graph",
    "Read the persisted V2 genesis/draft graph. For a selected native structural successor use get_program_structural_revision; this graph is not rewritten by publication.",
    { programId: id },
    ["programId"],
    true,
  ),
  contract(
    "export_v2_program_revision_transfer",
    "Export a portable audited initial V2 graph, server anchor, confirmed reschedule history and validated draft availability and composition bindings, or a native phase authoring ledger. Rejects published or composed execution evidence.",
    { programId: id },
    ["programId"],
    true,
  ),
  contract(
    "import_v2_program_revision_transfer",
    "Atomically import a V2 initial graph, schedule anchor, provenance-preserving moves, and optional draft availability and composition bindings or native phases into a new owned target draft. Does not enable execution.",
    { programId: id, operationId, document: transferDocument },
    ["programId", "operationId", "document"],
    false,
  ),
  contract(
    "export_v2_program_revision_state",
    "Read an audited current V2 draft graph plus confirmed revision evidence; intentionally not importable or executable.",
    { programId: id },
    ["programId"],
    true,
  ),
  contract(
    "export_v2_program_draft",
    "Export an unchanged initial V2 draft as a versioned, hashed graph. Revised drafts and published programs are not exportable.",
    { programId: id },
    ["programId"],
    true,
  ),
  contract(
    "import_v2_program_draft",
    "Import a versioned V2 source graph into an owned program as its first V2 draft. Does not publish workouts or overwrite existing V2 edits.",
    { programId: id, operationId, document: { type: "object", additionalProperties: true } },
    ["programId", "operationId", "document"],
    false,
  ),
];
const readOnly = new Set(tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name));
const names = new Set(tools.map((t) => t.name));
const validId = (value) => typeof value === "string" && /^[A-Za-z0-9]{15}$/.test(value);
const validOperation = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(value);
const run = (event, principal, name, args) => {
  if (!names.has(name)) throw new BadRequestError("Unknown V2 MCP operation.");
  const entry = authoring.get(name);
  if (entry) {
    const schema = entry.tool.inputSchema;
    if (
      !args ||
      typeof args !== "object" ||
      Array.isArray(args) ||
      Object.keys(args).some(
        (key) => !Object.prototype.hasOwnProperty.call(schema.properties, key),
      ) ||
      schema.required.some((key) => !Object.prototype.hasOwnProperty.call(args, key)) ||
      (schema.properties.programId && !validId(args.programId))
    )
      throw new BadRequestError("Invalid program authoring arguments.");
    const { programId, ...body } = args;
    const completion = name === "submit_v2_workout_completion";
    if (
      completion &&
      (!validId(body.executionId) ||
        !body.attempt ||
        typeof body.attempt !== "object" ||
        Array.isArray(body.attempt))
    )
      throw new BadRequestError("Invalid completion arguments.");
    const request = {
      app: event.app,
      auth: { id: principal.ownerId },
      request: {
        pathValue: (key) => (key === "executionId" && completion ? body.executionId : programId),
      },
      requestInfo: () => ({ body: completion ? body.attempt : body }),
      json: (status, value) => ({ status, value }),
    };
    return require(__hooks + "/" + entry.hook)[entry.action](request);
  }
  const expected = ["import_v2_program_draft", "import_v2_program_revision_transfer"].includes(name)
    ? ["programId", "operationId", "document"]
    : ["programId"];
  if (
    !args ||
    typeof args !== "object" ||
    Array.isArray(args) ||
    Object.keys(args).some((key) => !expected.includes(key)) ||
    !validId(args.programId) ||
    (["import_v2_program_draft", "import_v2_program_revision_transfer"].includes(name) &&
      (!validOperation(args.operationId) ||
        !args.document ||
        typeof args.document !== "object" ||
        Array.isArray(args.document)))
  )
    throw new BadRequestError("Invalid V2 MCP program arguments.");
  const request = {
    app: event.app,
    auth: { id: principal.ownerId },
    request: { pathValue: () => args.programId },
    requestInfo: () => ({
      body: {
        operationId: args.operationId,
        document: args.document,
      },
    }),
    json: (status, value) => ({ status, value }),
  };
  if (name === "export_v2_program_revision_transfer")
    return require(__hooks + "/program-model-v2-revision-transfer.cjs").exportTransfer(request);
  if (name === "import_v2_program_revision_transfer")
    return require(__hooks + "/program-model-v2-revision-transfer.cjs").importTransfer(request);
  if (name === "export_v2_program_revision_state")
    return require(__hooks + "/program-model-v2-revision-export.cjs").read(request);
  if (name === "get_v2_program_graph")
    return require(__hooks + "/program-model-v2.cjs").read(request);
  const interchange = require(__hooks + "/program-model-v2-interchange.cjs");
  return name === "export_v2_program_draft"
    ? interchange.exportDraft(request)
    : interchange.importDraft(request);
};
module.exports = { tools, readOnly, names, run, executionOperations };
