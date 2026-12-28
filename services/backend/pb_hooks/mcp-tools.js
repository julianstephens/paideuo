/* oxlint-disable import/no-commonjs */
const credentials = require(__hooks + "/service-credentials.cjs");
const imports = require(__hooks + "/imports.js");
const programEdits = require(__hooks + "/mcp-program-edits.cjs");
const v2Mcp = require(__hooks + "/mcp-v2-program.cjs");
const mediaMcp = require(__hooks + "/mcp-library-images.cjs");

const { publishedMcpOperations } = require(__hooks + "/nutrition-adapters.cjs");
const { metricsOutput, publishedToolScopes } = require(__hooks + "/nutrition-contracts.cjs");

const heartRateTool = "get_workout_heart_rate_recording";
const heartRateScope = "heart-rate:read";
const scheduleReadTools = new Set([
  "get_schedule_overview",
  "get_schedule_session",
  "get_schedule_recovery",
]);

const recoveryLogScopes = {
  get_recovery_log: "workouts:read",
  list_recovery_logs: "workouts:read",
  save_recovery_log: "workouts:write",
};
const recoveryDigest = { type: "string", pattern: "^[a-f0-9]{64}$" };
const recoveryDate = { type: "string", format: "date" };

const tools = [
  ...Array.from(publishedMcpOperations.values(), ({ contract }) => contract),
  ...Array.from(programEdits.operations.values(), ({ tool }) => tool),
  ...v2Mcp.tools,
  ...mediaMcp.tools,
  {
    name: "list_exercises",
    description: "List the owner's reusable exercise definitions.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "save_exercise",
    description: "Create or update an owner's exercise definition. Supply id to edit.",
    annotations: { destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string", minLength: 1, maxLength: 200 },
        isLoaded: { type: "boolean" },
        equipment: {
          type: ["string", "null"],
          enum: ["barbell", "dumbbell", "kettlebell", "exercise band", null],
        },
        instructions: { type: "string", maxLength: 10000 },
      },
      required: ["name", "isLoaded"],
      additionalProperties: false,
    },
  },
  {
    name: "get_exercise_history",
    description: "Get recent completed load records by stable exercise id.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        before: { type: "string", format: "date" },
        start: { type: "string", format: "date" },
        program: { type: "string" },
        block: { type: "string" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "preview_exercise_conversion",
    description:
      "Preview unlinked scheduled, completed, template, routine and program components. Read-only.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "apply_exercise_conversion",
    description:
      "Explicitly associate 1–100 previewed components with a stable exercise ID; does not rewrite recorded results.",
    annotations: { destructiveHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        exerciseId: { type: "string" },
        selections: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["scheduled", "template", "routine", "program"] },
              resourceId: { type: "string" },
              componentKey: { type: "string" },
              name: { type: "string" },
            },
            required: ["kind", "resourceId", "componentKey", "name"],
            additionalProperties: false,
          },
        },
      },
      required: ["exerciseId", "selections"],
      additionalProperties: false,
    },
  },
  {
    name: "list_programs",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "List programs owned by the authenticated principal.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_program",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Get an owned weekly-format program with blocks, weeks, slots and prescriptions. For native cycle-based programs, use get_program_structural_revision for the current graph, or get_v2_program_graph only for genesis evidence.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, externalId: { type: "string" } },
      additionalProperties: false,
      anyOf: [{ required: ["id"] }, { required: ["externalId"] }],
    },
  },
  {
    name: "create_draft",
    annotations: { destructiveHint: false, openWorldHint: false },
    description:
      "Compatibility operation for weekly-format drafts. For new cycle-based programs, use create_native_program instead.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 200 },
        externalId: { type: "string", maxLength: 200 },
        description: { type: "string", maxLength: 10000 },
        objective: { type: "string", maxLength: 10000 },
        operationId: { type: "string", maxLength: 200 },
      },
      required: ["name", "externalId"],
      additionalProperties: false,
    },
  },
  {
    name: "preview_import",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Validate and preview an import without writing or consuming a preview.",
    inputSchema: {
      type: "object",
      properties: { document: { type: "object" } },
      required: ["document"],
      additionalProperties: false,
    },
  },
  {
    name: "commit_import",
    annotations: { destructiveHint: true, openWorldHint: false },
    description:
      "Commit an exact previewed import. Scheduled program imports require explicit approval.",
    inputSchema: {
      type: "object",
      properties: {
        previewToken: { type: "string" },
        document: { type: "object" },
        approvalReceipt: {
          type: "string",
          description: "Receipt issued by the owner approval endpoint for this preview.",
        },
        operationId: { type: "string", maxLength: 200 },
      },
      required: ["previewToken", "document"],
      additionalProperties: false,
    },
  },
  {
    name: "record_workout",
    annotations: { destructiveHint: true, openWorldHint: false },
    description:
      "Record workout results through the validated batch ingestion service. Include data.componentExecutions (componentKey, status, resolvedAt, optional reason) to declare lifecycle independently of actuals. Omission preserves prior outcomes. For status-only corrections use correct_workout_component_executions.",
    inputSchema: {
      type: "object",
      properties: {
        data: { type: "object" },
        operationId: { type: "string", maxLength: 200 },
        replaceExistingCompletion: { type: "boolean" },
      },
      required: ["data"],
      additionalProperties: false,
    },
  },
  {
    name: "correct_workout_component_executions",
    annotations: { destructiveHint: true, openWorldHint: false },
    description:
      "Replace explicit lifecycle outcomes on an owned completed workout without changing measurements, timing or completion. For a sealed native receipt, use componentExecutionRevision as revision from get_schedule_session (the correction is append-only); for standalone use revision. Retained observations without a correction revision remain read-only. Provide snapshot component keys; omit a key to clear its historical status, or set unresolved to undo a resolution. An empty list clears all outcomes. Service credentials require history rewrite authorization.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        revision: { type: "string", minLength: 1 },
        componentExecutions: {
          type: "array",
          maxItems: 1000,
          items: {
            type: "object",
            properties: {
              componentKey: { type: "string", minLength: 1 },
              status: { enum: ["unresolved", "completed_as_prescribed", "modified", "skipped"] },
              resolvedAt: { type: ["integer", "null"] },
              reason: { type: "string", minLength: 1, maxLength: 10000 },
            },
            required: ["componentKey", "status", "resolvedAt"],
            additionalProperties: false,
          },
        },
      },
      required: ["id", "revision", "componentExecutions"],
      additionalProperties: false,
    },
  },
  {
    name: "submit_check_ins",
    annotations: { destructiveHint: true, openWorldHint: false },
    description: "Submit check-in observations through the validated batch ingestion service.",
    inputSchema: {
      type: "object",
      properties: {
        entries: { type: "array", items: { type: "object" } },
        operationId: { type: "string", maxLength: 200 },
      },
      required: ["entries"],
      additionalProperties: false,
    },
  },
  {
    name: "fetch_metrics",
    outputSchema: metricsOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Fetch metrics for an owned program or custom date window. Component adherence and participation use only explicitly resolved required components; status coverage includes explicit unresolved results, and unknowns are separate. Nutrition totals require nutrition:read for service credentials and OAuth grants.",
    inputSchema: {
      type: "object",
      properties: {
        view: { enum: ["weekly", "block", "program", "custom"] },
        program: { type: "string" },
        block: { type: "string" },
        start: { type: "string", format: "date" },
        end: { type: "string", format: "date" },
      },
      required: ["view"],
      additionalProperties: false,
    },
  },
  {
    name: "get_schedule_overview",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Read a compact schedule for up to 42 inclusive days, with workout cards, cycle and rest context, and compliance totals. No execution authority or full prescriptions.",
    inputSchema: {
      type: "object",
      properties: {
        start: { type: "string", format: "date" },
        end: { type: "string", format: "date" },
      },
      required: ["start", "end"],
      additionalProperties: false,
    },
  },
  {
    name: "get_schedule_session",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Read full calendar session detail for an owned workout at its scheduled civil date (use the id and scheduledDate from get_schedule_overview). Refresh the schedule after a move or deletion.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        date: { type: "string", format: "date" },
      },
      required: ["id", "date"],
      additionalProperties: false,
    },
  },
  {
    name: "get_schedule_recovery",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Read an exact published recovery protocol snapshot using its occurrenceKey, date and snapshotHash from get_schedule_overview. Not a workout or execution authorization.",
    inputSchema: {
      type: "object",
      properties: {
        occurrenceKey: { type: "string", pattern: "^[a-f0-9]{64}$" },
        date: { type: "string", format: "date" },
        snapshotHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
      },
      required: ["occurrenceKey", "date", "snapshotHash"],
      additionalProperties: false,
    },
  },
  {
    name: "get_recovery_log",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Get an owner's recovery occurrence evidence and immutable correction history. Unlogged occurrences have no latest receipt.",
    inputSchema: {
      type: "object",
      properties: { occurrenceKey: recoveryDigest },
      required: ["occurrenceKey"],
      additionalProperties: false,
    },
  },
  {
    name: "list_recovery_logs",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "List latest recovery evidence for up to 42 civil dates, including historical prescriptions no longer assigned. Separate from workouts and recovery check-ins.",
    inputSchema: {
      type: "object",
      properties: { start: recoveryDate, end: recoveryDate },
      required: ["start", "end"],
      additionalProperties: false,
    },
  },
  {
    name: "save_recovery_log",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Record explicit outcomes for all activities of a published recovery occurrence. Use the exact snapshot hash and date, expected log version (0 for first save), and a stable operation ID for retries. Corrections append; never complete a workout or auto-confirm recovery.",
    inputSchema: {
      type: "object",
      properties: {
        schemaVersion: { type: "integer", enum: [1] },
        occurrenceKey: recoveryDigest,
        snapshotHash: recoveryDigest,
        date: recoveryDate,
        expectedVersion: { type: "integer", minimum: 0, maximum: 2147483646 },
        operationId: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$" },
        activities: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              componentKey: { type: "string", pattern: "^recovery:[a-f0-9]{64}$" },
              status: { enum: ["unresolved", "completed_as_prescribed", "modified", "skipped"] },
              resolvedAt: {
                type: ["integer", "null"],
                description: "Unix milliseconds; null only for unresolved.",
              },
              reason: { type: "string", minLength: 1, maxLength: 10000 },
              actualDurationSeconds: { type: "integer", minimum: 0, maximum: 86400 },
            },
            required: ["componentKey", "status", "resolvedAt"],
            additionalProperties: false,
          },
        },
        notes: { type: "string", maxLength: 10000 },
      },
      required: [
        "schemaVersion",
        "occurrenceKey",
        "snapshotHash",
        "date",
        "expectedVersion",
        "operationId",
        "activities",
        "notes",
      ],
      additionalProperties: false,
    },
  },
  {
    name: "list_workouts",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "List scheduled workouts (both one-off and program-based) for a date range.",
    inputSchema: {
      type: "object",
      properties: {
        start: { type: "string", format: "date" },
        end: { type: "string", format: "date" },
      },
      required: ["start", "end"],
      additionalProperties: false,
    },
  },
  {
    name: "get_workout",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Get details of a specific scheduled workout.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: heartRateTool,
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Get the saved heart-rate recording and raw samples for an owned scheduled workout or completed V2 execution.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", minLength: 1 } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "create_one_off_workout",
    annotations: { destructiveHint: true, openWorldHint: false },
    description: "Create a one-off workout for a specific date.",
    inputSchema: {
      type: "object",
      properties: {
        scheduledDate: { type: "string", format: "date" },
        timezone: { type: "string", maxLength: 100 },
        prescription: {
          type: "object",
          properties: {
            components: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  samplingProtocol: require("./aerobic-measurements.cjs").protocolSchema,
                },
              },
            },
          },
        },
        operationId: { type: "string", maxLength: 36 },
      },
      required: ["scheduledDate", "timezone", "prescription", "operationId"],
      additionalProperties: false,
    },
  },
  {
    name: "edit_one_off_workout",
    annotations: { destructiveHint: true, openWorldHint: false },
    description: "Edit an existing one-off workout prescription or scheduled date.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        prescription: {
          type: "object",
          properties: {
            components: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  samplingProtocol: require("./aerobic-measurements.cjs").protocolSchema,
                },
              },
            },
          },
        },
        scheduledDate: { type: "string", format: "date" },
      },
      additionalProperties: false,
      anyOf: [{ required: ["id", "prescription"] }, { required: ["id", "scheduledDate"] }],
    },
  },
  {
    name: "delete_one_off_workout",
    annotations: { destructiveHint: true, openWorldHint: false },
    description: "Delete a one-off workout.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
];

const rpcError = (status, message) => {
  const error = new Error(message);
  error.status = status;
  error.rpcCode =
    status === 401
      ? -32001
      : status === 403
        ? -32003
        : status === 409
          ? -32009
          : status === -32601
            ? -32601
            : status === -32602
              ? -32602
              : status === -32600
                ? -32600
                : -32000;
  return error;
};

const principalForEvent = (event) => {
  if (event.auth?.id) return credentials.importPrincipalFromEvent(event);
  return credentials.servicePrincipalFromEvent(event);
};

const requireScope = (principal, scope) => {
  if (principal.type === "user") return;
  if (!principal.scopes.has(scope)) throw rpcError(403, `Missing required scope: ${scope}.`);
};

const cloneBodyEvent = (event, body) => ({
  app: event.app,
  auth: event.auth,
  requestInfo: () => ({ body }),
  request: event.request,
  json: (status, value) => ({ status, value }),
});

const find = (db, collection, filter, params, sort = "") =>
  db.findRecordsByFilter(collection, filter, sort, 0, 0, params);

const listPrograms = (event, principal) => {
  requireScope(principal, "programs:read");
  return find(
    event.app,
    "paideuo_programs",
    "owner = {:owner}",
    { owner: principal.ownerId },
    "-updated",
  ).map((record) => ({
    id: record.id,
    externalId: record.getString("external_id"),
    name: record.getString("name"),
    status: require(__hooks + "/program-model-v2-lifecycle.cjs").status(event.app, record),
  }));
};

const getProgram = (event, principal, args) => {
  requireScope(principal, "programs:read");
  if (!args.id && !args.externalId)
    throw new BadRequestError("Provide a program id or externalId.");
  const filter = args.id
    ? "id = {:id} && owner = {:owner}"
    : "external_id = {:externalId} && owner = {:owner}";
  const params = args.id
    ? { id: args.id, owner: principal.ownerId }
    : { externalId: args.externalId, owner: principal.ownerId };
  let result;
  event.app.runInTransaction((tx) => {
    const record = find(tx, "paideuo_programs", filter, params)[0];
    if (!record) throw new NotFoundError("Program not found.");
    const parents = { program: record.id };
    const schedule = find(tx, "paideuo_program_schedules", "program = {:program}", parents)[0];
    const groupByParent = (collection, filter, relation) => {
      const groups = new Map();
      for (const row of find(tx, collection, filter, parents, "position,id")) {
        const parent = row.getString(relation);
        if (!groups.has(parent)) groups.set(parent, []);
        groups.get(parent).push(row);
      }
      return groups;
    };
    const slots = groupByParent("paideuo_session_slots", "block.program = {:program}", "block");
    const weeks = groupByParent("paideuo_program_weeks", "block.program = {:program}", "block");
    const prescriptions = new Map();
    for (const row of find(
      tx,
      "paideuo_session_prescriptions",
      "program_week.block.program = {:program}",
      parents,
      "id",
    )) {
      const week = row.getString("program_week");
      if (!prescriptions.has(week)) prescriptions.set(week, []);
      prescriptions.get(week).push(row);
    }
    const components = groupByParent(
      "paideuo_training_components",
      "prescription.program_week.block.program = {:program}",
      "prescription",
    );
    const identity = (row) => ({ id: row.id, externalId: row.getString("external_id") });
    const duration = (row, field) =>
      row.getBool("duration_specified") || row.getInt(field) > 0 ? row.getInt(field) : null;
    result = {
      ...identity(record),
      name: record.getString("name"),
      objective: record.getString("objective"),
      description: record.getString("description"),
      status: require(__hooks + "/program-model-v2-lifecycle.cjs").status(tx, record),
      scheduled: Boolean(schedule),
      blocks: find(tx, "paideuo_blocks", "program = {:program}", parents, "position,id").map(
        (block) => ({
          ...identity(block),
          name: block.getString("name"),
          objective: block.getString("objective"),
          position: block.getInt("position"),
          durationWeeks: block.getInt("duration_weeks"),
          slots: (slots.get(block.id) ?? []).map((slot) => ({
            ...identity(slot),
            position: slot.getInt("position"),
            weekday: slot.getInt("weekday"),
            label: slot.getString("label"),
            baseline: JSON.parse(slot.getString("baseline") || "null"),
          })),
          weeks: (weeks.get(block.id) ?? []).map((week) => ({
            ...identity(week),
            position: week.getInt("position"),
            label: week.getString("label"),
            focus: week.getString("focus"),
            weekType: week.getString("week_type"),
            prescriptions: (prescriptions.get(week.id) ?? []).map((prescription) => ({
              ...identity(prescription),
              slotId: prescription.getString("slot"),
              workout: {
                title: prescription.getString("title"),
                description: prescription.getString("description"),
                sessionType: prescription.getString("session_type"),
                optional: prescription.getBool("optional"),
                requiredMeasurements:
                  JSON.parse(prescription.getString("required_measurements") || "null") ?? [],
                notes: prescription.getString("notes"),
                plannedDurationMin: duration(prescription, "planned_duration_min"),
                plannedIntensity: prescription.getString("planned_intensity") || null,
                components: (components.get(prescription.id) ?? []).map((component) => {
                  const routine = JSON.parse(component.getString("routine") || "null");
                  const samplingProtocol = JSON.parse(
                    component.getString("sampling_protocol") || "null",
                  );
                  return {
                    id: component.id,
                    key: component.getString("external_key") || component.id,
                    position: component.getInt("position"),
                    name: component.getString("name"),
                    instructions: component.getString("instructions"),
                    durationMin: duration(component, "duration_min"),
                    durationMax: component.getBool("duration_max_specified")
                      ? component.getInt("duration_max")
                      : null,
                    classification: component.getString("classification") || null,
                    optional: component.getBool("optional"),
                    targets: JSON.parse(component.getString("targets") || "null"),
                    ...(routine ? { routine } : {}),
                    ...(samplingProtocol ? { samplingProtocol } : {}),
                  };
                }),
              },
            })),
          })),
        }),
      ),
    };
  });
  return result;
};

const requireImportScopes = (principal, kind) => {
  for (const scope of credentials.requiredScopesForImportKind(kind)) requireScope(principal, scope);
};

const serviceResult = ({ status, value }) => {
  if (status >= 400) {
    const error = rpcError(status, value.message ?? "The operation failed.");
    error.details = value;
    throw error;
  }
  return value;
};

const makeDraftDocument = (args) => ({
  schema: "paideuo",
  version: 1,
  kind: "program",
  data: {
    program: {
      externalId: args.externalId,
      name: args.name,
      description: args.description ?? "",
      objective: args.objective ?? "",
      status: "draft",
    },
    blocks: [],
  },
});

const presentWorkout = (row, completion = null) => {
  const snapshot = JSON.parse(row.getString("prescription_snapshot") || "{}");
  return {
    id: row.id,
    scheduledDate: row.getString("scheduled_date"),
    timezone: row.getString("timezone"),
    status: row.getString("status"),
    completedDate: completion?.completedDate ?? null,
    actualDurationMin: completion?.actualDurationMin ?? null,
    sessionRpe: completion?.sessionRpe ?? null,
    completionNotes: completion?.notes ?? null,
    completion,
    prescription: {
      title: snapshot.title || "",
      sessionType: snapshot.sessionType || "other",
      optional: snapshot.optional === true,
      requiredMeasurements: snapshot.requiredMeasurements ?? [],
      description: snapshot.description || "",
      notes: snapshot.notes || "",
      plannedDurationMin: snapshot.plannedDurationMin,
      plannedDurationMax: snapshot.plannedDurationMax,
      plannedRpeMin: snapshot.plannedRpeMin,
      plannedRpeMax: snapshot.plannedRpeMax,
      plannedIntensity: snapshot.plannedIntensity,
      kind: snapshot.kind,
      rest: snapshot.rest || false,
      components: snapshot.components || [],
    },
  };
};

const presentNativeWorkout = (session) => ({
  ...session,
  completedDate: session.completion?.completedDate ?? null,
  actualDurationMin: session.completion?.actualDurationMin ?? null,
  sessionRpe: session.completion?.sessionRpe ?? null,
  completionNotes: session.completion?.notes ?? null,
});

const listWorkouts = (event, principal, args) => {
  requireScope(principal, "workouts:read");
  const dates = require(__hooks + "/calendar-dates.js");
  const first = dates.parse(args.start);
  const last = dates.parse(args.end);
  if (!first || !last || last < first || last.getTime() - first.getTime() > 41 * 86400000) {
    throw rpcError(400, "Provide a valid date range of up to 42 days.");
  }
  const { ownerFilter } = require(__hooks + "/calendar-sessions.js");
  let workouts = [];
  event.app.runInTransaction((tx) => {
    const records = find(
      tx,
      "paideuo_scheduled_sessions",
      ownerFilter() +
        " && deleted = false && scheduled_date >= {:start} && scheduled_date <= {:end}",
      { owner: principal.ownerId, start: args.start, end: args.end },
      "scheduled_date,slot_position,schedule,id",
    );
    tx.expandRecords(records, ["schedule"], null);
    workouts = records.map((record) => presentWorkout(record));
    const native = require(__hooks + "/program-model-v2-native-calendar.cjs");
    workouts.push(
      ...native
        .read(tx, { owner: principal.ownerId, start: args.start, end: args.end })
        .map(presentNativeWorkout),
    );
    workouts.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
  });
  return workouts;
};

const getWorkout = (event, principal, args) => {
  requireScope(principal, "workouts:read");
  if (!args.id) throw rpcError(-32602, "Provide a workout id.");
  const { ownerFilter, completionCollection, completionData } = require(
    __hooks + "/calendar-sessions.js",
  );
  let workout = null;
  event.app.runInTransaction((tx) => {
    if (args.id.startsWith("v2-runtime:")) {
      const native = require(__hooks + "/program-model-v2-native-calendar.cjs");
      const session = native.read(tx, { owner: principal.ownerId }).find((s) => s.id === args.id);
      if (!session) throw rpcError(404, "Workout not found.");
      workout = presentNativeWorkout(session);
      return;
    }
    const record = find(
      tx,
      "paideuo_scheduled_sessions",
      ownerFilter() + " && id = {:id} && deleted = false",
      { id: args.id, owner: principal.ownerId },
    )[0];
    if (!record) throw rpcError(404, "Workout not found.");
    const completion = find(tx, completionCollection, "session = {:session}", {
      session: record.id,
    })[0];
    workout = presentWorkout(record, completionData(completion ?? null));
    const componentExecutions = require(__hooks + "/component-execution-store.cjs").read(
      completion,
      workout.prescription,
    );
    if (componentExecutions !== undefined) {
      if (
        workout.status !== "completed" ||
        workout.prescription.rest ||
        workout.prescription.sessionType === "rest"
      )
        throw new ApiError(409, "Saved component execution evidence requires reconciliation.");
      workout.componentExecutions = componentExecutions;
    }
  });
  return workout;
};

const createOneOffWorkout = (event, principal, args) => {
  requireScope(principal, "workouts:write");
  if (!args.scheduledDate || !args.timezone || !args.prescription || !args.operationId) {
    throw rpcError(-32602, "Provide scheduledDate, timezone, prescription, and operationId.");
  }
  const dates = require(__hooks + "/calendar-dates.js");
  if (!dates.parse(args.scheduledDate)) {
    throw rpcError(400, "Provide a valid scheduledDate.");
  }
  if (!dates.validTimezone(args.timezone)) {
    throw rpcError(400, "Provide a valid timezone.");
  }
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(args.operationId)) {
    throw rpcError(400, "Provide a valid operationId (UUID format).");
  }
  const parsePrescription = require(__hooks + "/workout-prescriptions.js");
  const snapshot = parsePrescription(args.prescription);
  const requestHash = $security.sha256(
    JSON.stringify([args.scheduledDate, args.timezone, snapshot]),
  );
  let id;
  event.app.runInTransaction((tx) => {
    const collection = "paideuo_scheduled_sessions";
    const existing = find(tx, collection, "owner = {:owner} && operation_id = {:operationId}", {
      owner: principal.ownerId,
      operationId: args.operationId,
    })[0];
    if (existing) {
      if (existing.getString("request_hash") !== requestHash) {
        throw rpcError(409, "This workout was already saved. Use a different operationId.");
      }
      id = existing.id;
      return;
    }
    const row = new Record(tx.findCollectionByNameOrId(collection), {
      owner: principal.ownerId,
      timezone: args.timezone,
      operation_id: args.operationId,
      request_hash: requestHash,
      scheduled_date: args.scheduledDate,
      original_date: args.scheduledDate,
      slot_position: 1,
      prescription_snapshot: snapshot,
      status: "planned",
    });
    tx.save(row);
    id = row.id;
  });
  return { id };
};

const editOneOffWorkout = (event, principal, args) => {
  requireScope(principal, "workouts:write");
  if (!args.id) throw rpcError(-32602, "Provide an id.");
  if (!args.prescription && !args.scheduledDate) {
    throw rpcError(-32602, "Provide either prescription or scheduledDate to edit.");
  }
  const dates = require(__hooks + "/calendar-dates.js");
  if (args.scheduledDate && !dates.parse(args.scheduledDate)) {
    throw rpcError(400, "Provide a valid scheduledDate.");
  }
  let workout = null;
  event.app.runInTransaction((tx) => {
    const collection = "paideuo_scheduled_sessions";
    const record = find(tx, collection, "id = {:id} && owner = {:owner} && deleted = false", {
      id: args.id,
      owner: principal.ownerId,
    })[0];
    if (!record) throw rpcError(404, "Workout not found.");
    if (args.prescription) {
      const parsePrescription = require(__hooks + "/workout-prescriptions.js");
      if (record.getString("status") === "completed")
        throw rpcError(409, "This workout is already completed.");
      const previous = JSON.parse(record.getString("prescription_snapshot") || "{}");
      const snapshot = parsePrescription(args.prescription, previous.components ?? []);
      record.set("prescription_snapshot", JSON.stringify(snapshot));
    }
    if (args.scheduledDate) {
      record.set("scheduled_date", args.scheduledDate);
    }
    tx.save(record);
    workout = presentWorkout(record);
  });
  return workout;
};

const deleteOneOffWorkout = (event, principal, args) => {
  requireScope(principal, "workouts:write");
  if (!args.id) throw rpcError(-32602, "Provide an id.");
  event.app.runInTransaction((tx) => {
    const collection = "paideuo_scheduled_sessions";
    const record = find(tx, collection, "id = {:id} && owner = {:owner} && deleted = false", {
      id: args.id,
      owner: principal.ownerId,
    })[0];
    if (!record) throw rpcError(404, "Workout not found.");
    require(__hooks + "/google-health-recordings.js").remove(tx, principal.ownerId, args.id);
    record.set("deleted", true);
    tx.save(record);
  });
  return { id: args.id, deleted: true };
};

const callTool = (event, principal, name, args = {}) => {
  if (mediaMcp.names.has(name)) {
    const scope = mediaMcp.scope(name);
    if (principal.oauthScopes && !principal.oauthScopes.has(scope))
      throw rpcError(403, `Missing required scope: ${scope}.`);
    requireScope(principal, scope);
    return mediaMcp.run(event.app, principal.ownerId, name, args);
  }
  if (
    name === "list_exercises" ||
    name === "save_exercise" ||
    name === "get_exercise_history" ||
    name === "preview_exercise_conversion" ||
    name === "apply_exercise_conversion"
  ) {
    const lib = require(__hooks + "/exercise-library.js");
    const read =
      name === "list_exercises" ||
      name === "get_exercise_history" ||
      name === "preview_exercise_conversion";
    const requiredScope = read ? "programs:read" : "programs:write";
    if (principal.oauthScopes && !principal.oauthScopes.has(requiredScope)) {
      throw rpcError(403, `Missing required scope: ${requiredScope}.`);
    }
    requireScope(principal, requiredScope);
    const owner = principal.ownerId;
    if (name === "list_exercises") return lib.list(event.app, owner);
    if (name === "save_exercise") return lib.save(event.app, owner, args, args.id ?? null);
    if (name === "get_exercise_history") {
      return lib.exerciseHistory(event.app, owner, args.id, args.before, null, {
        start: args.start,
        program: args.program,
        block: args.block,
      });
    }
    if (name === "preview_exercise_conversion") return lib.preview(event.app, owner);
    return lib.convert(event.app, owner, args);
  }
  if (name === heartRateTool) {
    if (principal.oauthScopes && !principal.oauthScopes.has(heartRateScope)) {
      throw rpcError(403, `Missing required scope: ${heartRateScope}.`);
    }
    requireScope(principal, heartRateScope);
    if (typeof args.id !== "string" || !args.id.trim() || Object.keys(args).length !== 1) {
      throw rpcError(400, "Provide a scheduled workout id.");
    }
    const { readWorkoutRecording } = require(__hooks + "/google-health-workout-check.js");
    let result;
    event.app.runInTransaction((tx) => {
      result = readWorkoutRecording(tx, principal.ownerId, args.id);
    });
    return result;
  }
  const nutrition = publishedMcpOperations.get(name);
  if (nutrition) return nutrition.invoke(event.app, principal, args);
  if (v2Mcp.names.has(name)) {
    const scope = v2Mcp.executionOperations.has(name)
      ? v2Mcp.readOnly.has(name)
        ? "workouts:read"
        : "workouts:write"
      : v2Mcp.readOnly.has(name)
        ? "programs:read"
        : "programs:write";
    if (principal.oauthScopes && !principal.oauthScopes.has(scope))
      throw rpcError(403, `Missing required scope: ${scope}.`);
    requireScope(principal, scope);
    return serviceResult(v2Mcp.run(event, principal, name, args));
  }
  const operation = programEdits.operations.get(name);
  if (operation) {
    requireScope(principal, operation.readOnly ? "programs:read" : "programs:write");
    return serviceResult(programEdits.run(event, principal, operation, args));
  }
  if (name === "list_programs") return listPrograms(event, principal);
  if (name === "get_program") return getProgram(event, principal, args);
  if (name === "create_draft") {
    requireImportScopes(principal, "program");
    const body = makeDraftDocument(args);
    if (args.operationId) body.operationId = args.operationId;
    return serviceResult(
      imports.domainBatch(cloneBodyEvent(event, body), "program", principal, { createOnly: true }),
    );
  }
  if (name === "preview_import") {
    requireImportScopes(principal, args.document?.kind);
    return serviceResult(imports.preview(cloneBodyEvent(event, args.document), principal));
  }
  if (name === "commit_import") {
    requireImportScopes(principal, args.document?.kind);
    const body = {
      previewToken: args.previewToken,
      document: args.document,
      approvalReceipt: args.approvalReceipt,
    };
    if (args.operationId) body.operationId = args.operationId;
    return serviceResult(
      imports.commit(cloneBodyEvent(event, body), principal, {
        requireApproval: true,
        generatedOperationId:
          typeof args.previewToken === "string"
            ? `mcp:${$security.sha256(args.previewToken)}`
            : null,
      }),
    );
  }
  if (name === "record_workout") {
    requireImportScopes(principal, "workout-component-results");
    const body = { ...args.data };
    if (args.operationId) body.operationId = args.operationId;
    if (args.replaceExistingCompletion != null) {
      body.replaceExistingCompletion = args.replaceExistingCompletion;
    }
    return serviceResult(
      imports.domainBatch(cloneBodyEvent(event, body), "workout-component-results", principal),
    );
  }
  if (name === "correct_workout_component_executions") {
    requireScope(principal, "workouts:write");
    if (principal.oauthScopes && !principal.oauthScopes.has("workouts:write"))
      throw rpcError(403, "Missing required scope: workouts:write.");
    if (principal.type === "service" && !principal.allowHistoryRewrite)
      throw rpcError(403, "Component outcome correction requires history rewrite authorization.");
    return require(__hooks + "/component-execution-store.cjs").correct(
      event.app,
      principal.ownerId,
      args,
    );
  }
  if (name === "submit_check_ins") {
    requireImportScopes(principal, "daily-check-ins");
    const body = { entries: args.entries };
    if (args.operationId) body.operationId = args.operationId;
    return serviceResult(
      imports.domainBatch(cloneBodyEvent(event, body), "daily-check-ins", principal),
    );
  }
  if (name === "fetch_metrics") {
    requireScope(principal, "metrics:read");
    const metricEvent = {
      app: event.app,
      request: {
        url: {
          query: () => ({
            get: (key) =>
              ({
                view: args.view,
                program: args.program,
                block: args.block,
                start: args.start,
                end: args.end,
              })[key] ?? null,
          }),
        },
      },
      json: (status, value) => ({ status, value }),
    };
    const result = require(__hooks + "/metrics.js").report(metricEvent, {
      owner: principal.ownerId,
      includeFoodNutrition: principal.type === "user" || principal.scopes.has("nutrition:read"),
    });
    return result.status ? serviceResult(result) : result;
  }
  if (Object.hasOwn(recoveryLogScopes, name)) {
    const scope = recoveryLogScopes[name];
    if (principal.oauthScopes && !principal.oauthScopes.has(scope))
      throw rpcError(403, `Missing required scope: ${scope}.`);
    requireScope(principal, scope);
    const recovery = require(__hooks + "/program-model-v2-recovery-logs.cjs");
    if (name === "get_recovery_log") return recovery.get(event.app, principal.ownerId, args);
    if (name === "list_recovery_logs") return recovery.list(event.app, principal.ownerId, args);
    return recovery.save(event.app, principal.ownerId, args);
  }
  if (scheduleReadTools.has(name)) {
    requireScope(principal, "workouts:read");
    const schedule = require(__hooks + "/schedule-overview.cjs");
    if (name === "get_schedule_overview")
      return schedule.overview(event.app, principal.ownerId, args);
    if (name === "get_schedule_recovery")
      return schedule.recoveryDetail(event.app, principal.ownerId, args);
    return schedule.detail(event.app, principal.ownerId, args);
  }
  if (name === "list_workouts") return listWorkouts(event, principal, args);
  if (name === "get_workout") return getWorkout(event, principal, args);
  if (name === "create_one_off_workout") return createOneOffWorkout(event, principal, args);
  if (name === "edit_one_off_workout") return editOneOffWorkout(event, principal, args);
  if (name === "delete_one_off_workout") return deleteOneOffWorkout(event, principal, args);
  throw rpcError(-32601, `Unknown tool: ${name}`);
};

const oauthScopesForTool = (oauthScope, name) => {
  const exerciseTools = [
    "list_exercises",
    "save_exercise",
    "get_exercise_history",
    "preview_exercise_conversion",
    "apply_exercise_conversion",
  ];
  const exerciseScope = exerciseTools.includes(name)
    ? ["list_exercises", "get_exercise_history", "preview_exercise_conversion"].includes(name)
      ? "programs:read"
      : "programs:write"
    : null;
  const toolScope =
    (mediaMcp.names.has(name) ? mediaMcp.scope(name) : null) ??
    exerciseScope ??
    (scheduleReadTools.has(name) ? "workouts:read" : null) ??
    (Object.hasOwn(recoveryLogScopes, name) ? recoveryLogScopes[name] : null) ??
    (name === "correct_workout_component_executions" ? "workouts:write" : null) ??
    (v2Mcp.executionOperations.has(name)
      ? v2Mcp.readOnly.has(name)
        ? "workouts:read"
        : "workouts:write"
      : v2Mcp.names.has(name)
        ? v2Mcp.readOnly.has(name)
          ? "programs:read"
          : "programs:write"
        : name === heartRateTool
          ? heartRateScope
          : publishedToolScopes.get(name));
  return toolScope ? [oauthScope, toolScope] : [oauthScope];
};

const jsonRpc = (event, principal, request, { oauthScope }) => {
  if (!request || request.jsonrpc !== "2.0") {
    throw rpcError(-32600, "Invalid JSON-RPC request.");
  }
  if (request.method === "initialize") {
    return {
      protocolVersion: ["2025-03-26", "2025-06-18", "2025-11-25"].includes(
        request.params?.protocolVersion,
      )
        ? request.params.protocolVersion
        : "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "paideuo-mcp", version: "1.0.0" },
    };
  }
  if (request.method === "notifications/initialized") return null;
  if (request.method === "ping") return {};
  if (request.method === "tools/list") {
    if (!oauthScope) return { tools };
    return {
      tools: tools.map((tool) => {
        const securitySchemes = [
          { type: "oauth2", scopes: oauthScopesForTool(oauthScope, tool.name) },
        ];
        return { ...tool, securitySchemes, _meta: { ...tool._meta, securitySchemes } };
      }),
    };
  }
  if (request.method === "tools/call") {
    const params = request.params;
    if (!params || typeof params.name !== "string") throw rpcError(-32602, "Invalid tool call.");
    const args = params.arguments ?? {};
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw rpcError(-32602, "Tool arguments must be an object.");
    }
    const toolResult = (value, isError) => {
      const structuredContent = Array.isArray(value) ? { items: value } : value;
      return {
        content: [{ type: "text", text: JSON.stringify(structuredContent) }],
        structuredContent,
        isError,
      };
    };
    try {
      return toolResult(callTool(event, principal, params.name, args), false);
    } catch (error) {
      if (error.rpcCode === -32601) throw error;
      const status = error.status ?? (error.name === "ImportValidationError" ? 400 : 500);
      const mediaFailure = status >= 500 && mediaMcp.names.has(params.name);
      const mediaError = mediaFailure ? mediaMcp.publicErrorMessage(error) : null;
      const timezoneError =
        status === 503 && v2Mcp.names.has(params.name)
          ? require(__hooks + "/program-model-v2-schedule-clock.cjs").publicErrorMessage(error)
          : null;
      return toolResult(
        {
          status,
          message:
            status < 500 ? error.message : (mediaError ?? timezoneError ?? "The operation failed."),
          ...(!mediaFailure && !timezoneError && error.details ? { details: error.details } : {}),
        },
        true,
      );
    }
  }
  throw rpcError(-32601, `Method not found: ${request.method}`);
};

const handle = (event, options = {}) => {
  const body = event.requestInfo().body;
  if (
    body?.method === "tools/call" &&
    (body.params?.name === heartRateTool ||
      mediaMcp.names.has(body.params?.name) ||
      scheduleReadTools.has(body.params?.name) ||
      Object.hasOwn(recoveryLogScopes, body.params?.name))
  ) {
    event.response.header().set("Cache-Control", "no-store");
  }
  let principal = null;
  try {
    principal = principalForEvent(event);
    if (options.oauthGrantScopes) principal.oauthScopes = new Set(options.oauthGrantScopes);
  } catch (error) {
    if (body?.method === "initialize" || body?.method === "ping") principal = null;
    else throw error;
  }
  return respond(event, principal, body, options);
};

const respond = (event, principal, body, options) => {
  if (Array.isArray(body)) {
    throw rpcError(-32600, "Batch JSON-RPC requests are not supported.");
  }
  try {
    if (!principal && body?.method !== "tools/list" && body?.method?.startsWith("tools/")) {
      throw rpcError(401, "Unauthorized.");
    }
    const value = jsonRpc(event, principal, body, options);
    if (body?.method?.startsWith("notifications/")) return event.noContent(202);
    return event.json(200, { jsonrpc: "2.0", id: body?.id ?? null, result: value });
  } catch (error) {
    const code =
      error.rpcCode ?? (error.status === 401 ? -32001 : error.status === 403 ? -32003 : -32000);
    return event.json(error.status && error.status >= 400 ? error.status : 200, {
      jsonrpc: "2.0",
      id: body?.id ?? null,
      error: { code, message: error.message || "MCP request failed" },
    });
  }
};

const discover = (event, oauthScope) => {
  const body = event.requestInfo().body;
  if (!["initialize", "notifications/initialized", "ping", "tools/list"].includes(body?.method))
    return undefined;
  return { response: respond(event, null, body, { oauthScope }) };
};

module.exports = { tools, principalForEvent, callTool, handle, discover };
