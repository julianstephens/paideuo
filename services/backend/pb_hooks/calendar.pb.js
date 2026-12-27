routerAdd(
  "POST",
  "/api/paideuo/calendar/sessions",
  (event) => require(__hooks + "/one-off-workouts.js")(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/calendar/strength-load-history",
  (event) => {
    event.response.header().set("Cache-Control", "no-store");
    const query = event.request.url.query();
    const name = query.get("exercise");
    const exerciseId = query.get("exerciseId");
    const before = query.get("before");
    const excludeSession = query.get("excludeSession");
    const { parse } = require(__hooks + "/calendar-dates.js");
    if (
      (!exerciseId && (typeof name !== "string" || !name.trim() || name.length > 160)) ||
      (exerciseId && !/^[a-z0-9]{15}$/.test(exerciseId)) ||
      !parse(before) ||
      (excludeSession && !/^(?:v2-(?:runtime|history):)?[a-z0-9]{15}$/.test(excludeSession))
    ) {
      throw new BadRequestError("Choose a valid exercise and scheduled date.");
    }
    const { ownerFilter, componentResultCollection } = require(__hooks + "/calendar-sessions.js");
    const { resultData } = require(__hooks + "/component-results.js");
    const { latestLoggedLoad } = require(__hooks + "/strength-load-history.js");
    let match = null;
    event.app.runInTransaction((tx) => {
      if (
        exerciseId &&
        !require(__hooks + "/exercise-library.js")
          .ownedExercise(tx, event.auth.id, exerciseId)
          .getBool("is_loaded")
      )
        return;
      const records = tx.findRecordsByFilter(
        componentResultCollection,
        "session.deleted = false && session.status = 'completed' && " +
          "session.scheduled_date <= {:before} && " +
          ownerFilter("session."),
        "-session.scheduled_date,-session.id",
        0,
        0,
        { owner: event.auth.id, before },
      );
      tx.expandRecords(records, ["session"], null);
      const history = records
        .map((row) => {
          const session = row.expandedOne("session");
          if (!session) return null;
          return {
            componentKey: row.getString("component_key"),
            strengthSets: resultData(row).strengthSets,
            session: {
              id: session.id,
              date: session.getString("scheduled_date"),
              prescription: JSON.parse(session.getString("prescription_snapshot") || "{}"),
            },
          };
        })
        .filter(Boolean);
      const completed = require(__hooks + "/program-model-v2-completed-consumer.cjs").sessions(
        tx,
        event.auth.id,
        before,
      );
      const { mergeCompletedHistory } = require(__hooks + "/strength-load-history.js");
      match = latestLoggedLoad(
        mergeCompletedHistory(history, completed),
        name,
        excludeSession?.replace(/^v2-history:/, ""),
        exerciseId,
      );
    });
    return event.json(200, { latest: match });
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/calendar/benchmark-setup",
  (event) => {
    event.response.header().set("Cache-Control", "no-store");
    const { benchmarkHistory } = require(__hooks + "/aerobic-review.js");
    const [latest] = benchmarkHistory(event.app, event.auth.id);
    return event.json(200, latest?.log.benchmark ?? null);
  },
  $apis.requireAuth("paideuo_users"),
);

// Read candidates across the full selected program history, without calendar summaries.
// Completeness remains a client projection until the shared evaluator is consolidated.
routerAdd(
  "GET",
  "/api/paideuo/calendar/attention",
  (event) => {
    const {
      ownerFilter,
      completionCollection,
      componentResultCollection,
      completionData,
      state,
      statusFor,
      calendarTodayIn,
    } = require(__hooks + "/calendar-sessions.js");
    const { resultData } = require(__hooks + "/component-results.js");
    const program = event.request.url.query().get("program");
    let result;
    event.app.runInTransaction((tx) => {
      const scope = program ? "schedule.program = {:program}" : "schedule = ''";
      const params = { owner: event.auth.id, ...(program ? { program } : {}) };
      const rows = tx.findRecordsByFilter(
        "paideuo_scheduled_sessions",
        ownerFilter() +
          " && " +
          scope +
          " && deleted = false && (status = 'planned' || status = 'completed')",
        "scheduled_date,id",
        0,
        0,
        params,
      );
      tx.expandRecords(rows, ["schedule.program"], null);
      const now = new DateTime();
      const todayByTimezone = new Map();
      const v2 = require(__hooks + "/program-model-v2-calendar-read.cjs").reader(tx, params.owner);
      const candidates = rows.flatMap((row) => {
        const prescription = JSON.parse(row.getString("prescription_snapshot") || "{}");
        const status = statusFor(row);
        const schedule = row.expandedOne("schedule");
        const sourceProgram = schedule?.expandedOne("program");
        const timezone = (schedule ?? row).getString("timezone");
        if (v2.activated(sourceProgram?.id))
          return [{ row, prescription, status, timezone, sourceProgram }];
        if (status === "rest" || prescription.optional) return [];
        if (!todayByTimezone.has(timezone))
          todayByTimezone.set(timezone, calendarTodayIn(timezone, now));
        if (status === "planned") {
          const today = todayByTimezone.get(timezone);
          if (!today || row.getString("scheduled_date") >= today) return [];
        } else if (
          !prescription.requiredMeasurements?.length &&
          !(prescription.components ?? []).some(
            (c) =>
              !c.optional &&
              (c.targets?.requiredMeasurements?.length ||
                c.samplingProtocol?.requiredCueMeasurements?.length),
          )
        )
          return [];
        return [{ row, prescription, status, timezone, sourceProgram }];
      });
      const completedIds = new Set(
        candidates.filter((c) => c.status === "completed").map((c) => c.row.id),
      );
      const completions = new Map();
      const results = new Map();
      if (completedIds.size) {
        const relatedScope = program
          ? "session.schedule.program = {:program}"
          : "session.schedule = ''";
        const filter =
          ownerFilter("session.") +
          " && " +
          relatedScope +
          " && session.deleted = false && session.status = 'completed'";
        for (const record of tx.findRecordsByFilter(
          completionCollection,
          filter,
          "",
          0,
          0,
          params,
        )) {
          if (completedIds.has(record.getString("session")))
            completions.set(record.getString("session"), record);
        }
        for (const record of tx.findRecordsByFilter(
          componentResultCollection,
          filter,
          "session,planned_position,id",
          0,
          0,
          params,
        )) {
          const id = record.getString("session");
          if (!completedIds.has(id)) continue;
          if (!results.has(id)) results.set(id, []);
          results.get(id).push(resultData(record));
        }
      }
      result = candidates
        .map(({ row, prescription, status, timezone, sourceProgram }) =>
          v2.project(row, {
            id: row.id,
            programId: sourceProgram?.id ?? null,
            programName: sourceProgram?.getString("name") ?? null,
            timezone,
            scheduledDate: row.getString("scheduled_date"),
            originalDate: row.getString("original_date"),
            manuallyMoved: row.getBool("manually_moved"),
            ...state(
              row,
              completionData(completions.get(row.id)),
              status,
              results.get(row.id) ?? [],
              require(__hooks + "/component-execution-store.cjs").read(completions.get(row.id)),
            ),
            prescription,
          }),
        )
        .filter((session) => {
          if (!v2.activated(session.programId)) return true;
          if (session.status === "rest" || session.prescription.optional) return false;
          if (session.status === "planned") {
            const today = calendarTodayIn(session.timezone, now);
            return today && session.scheduledDate < today;
          }
          return (
            session.status === "completed" &&
            (session.prescription.requiredMeasurements?.length ||
              (session.prescription.components ?? []).some(
                (c) =>
                  !c.optional &&
                  (c.targets?.requiredMeasurements?.length ||
                    c.samplingProtocol?.requiredCueMeasurements?.length),
              ))
          );
        });
      // No program parameter means standalone workouts, not every program.
      if (program) {
        const native = require(__hooks + "/program-model-v2-native-calendar.cjs");
        const projected = native.read(tx, { owner: params.owner, programId: program });
        result.push(
          ...native
            .attention(projected, (timezone) => calendarTodayIn(timezone, now))
            .map(native.enrich),
        );
        result.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
      }
    });
    return event.json(200, result);
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/calendar",
  (event) => {
    const calendar = require(__hooks + "/calendar-range.cjs");
    const query = event.request.url.query();
    const start = query.get("start");
    const end = query.get("end");
    if (!calendar.validRange(start, end)) {
      throw new BadRequestError("Choose a valid calendar range of up to 42 days.");
    }
    const includeSummary = query.get("summary") === "true";
    const params = { owner: event.auth.id, start, end };
    let result;
    event.app.runInTransaction((tx) => {
      const range = calendar.read(tx, params);
      result = includeSummary
        ? {
            sessions: range.sessions,
            trainingWeeks: calendar.trainingWeeks(tx, params, range.migrated.planning()),
            summary: calendar.summary(range),
          }
        : range.sessions;
    });
    return event.json(200, result);
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/calendar/overview",
  (event) => {
    const query = event.request.url.query();
    event.response.header().set("Cache-Control", "no-store");
    return event.json(
      200,
      require(__hooks + "/schedule-overview.cjs").overview(event.app, event.auth.id, {
        start: query.get("start"),
        end: query.get("end"),
      }),
    );
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/calendar/recovery/logs",
  (event) => {
    const query = event.request.url.query();
    event.response.header().set("Cache-Control", "no-store");
    return event.json(
      200,
      require(__hooks + "/program-model-v2-recovery-logs.cjs").list(event.app, event.auth.id, {
        start: query.get("start"),
        end: query.get("end"),
      }),
    );
  },
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/calendar/recovery/logs",
  (event) => {
    event.response.header().set("Cache-Control", "no-store");
    return event.json(
      200,
      require(__hooks + "/program-model-v2-recovery-logs.cjs").save(
        event.app,
        event.auth.id,
        event.requestInfo().body,
      ),
    );
  },
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "GET",
  "/api/paideuo/calendar/recovery/{occurrenceKey}/logs",
  (event) => {
    event.response.header().set("Cache-Control", "no-store");
    return event.json(
      200,
      require(__hooks + "/program-model-v2-recovery-logs.cjs").get(event.app, event.auth.id, {
        occurrenceKey: event.request.pathValue("occurrenceKey"),
      }),
    );
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/calendar/recovery/{occurrenceKey}",
  (event) => {
    event.response.header().set("Cache-Control", "no-store");
    const query = event.request.url.query();
    return event.json(
      200,
      require(__hooks + "/schedule-overview.cjs").recoveryDetail(event.app, event.auth.id, {
        occurrenceKey: event.request.pathValue("occurrenceKey"),
        date: query.get("date"),
        snapshotHash: query.get("snapshotHash"),
      }),
    );
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/calendar/sessions/{id}",
  (event) => {
    event.response.header().set("Cache-Control", "no-store");
    return event.json(
      200,
      require(__hooks + "/schedule-overview.cjs").detail(event.app, event.auth.id, {
        id: event.request.pathValue("id"),
        date: event.request.url.query().get("date"),
      }),
    );
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "DELETE",
  "/api/paideuo/calendar/sessions/{id}",
  (event) => {
    const {
      completionCollection,
      completionData,
      componentResultCollection,
      ownSession,
      sessionSchedule,
      state,
      statusFor,
      calendarTodayIn,
    } = require(__hooks + "/calendar-sessions.js");
    const id = event.request.pathValue("id");
    const { revision } = event.requestInfo().body;
    event.app.runInTransaction((tx) => {
      const row = ownSession(tx, id, event.auth.id);
      require(__hooks + "/program-model-v2-v1-guard.cjs").guard(
        tx,
        "paideuo_scheduled_sessions",
        row,
      );
      const [completion] = tx.findRecordsByFilter(
        completionCollection,
        "session = {:id}",
        "",
        1,
        0,
        {
          id,
        },
      );
      const resultRecords = tx.findRecordsByFilter(
        componentResultCollection,
        "session = {:id}",
        "planned_position,id",
        0,
        0,
        { id },
      );
      const { resultData } = require(__hooks + "/component-results.js");
      const today = calendarTodayIn(sessionSchedule(tx, row).getString("timezone"));
      if (
        state(
          row,
          completionData(completion),
          statusFor(row, today),
          resultRecords.map(resultData),
          require(__hooks + "/component-execution-store.cjs").read(completion),
        ).revision !== revision
      ) {
        throw new ApiError(409, "This session changed. Review it before deleting.");
      }
      if (completion) tx.delete(completion);
      for (const result of resultRecords) {
        tx.delete(result);
      }
      require(__hooks + "/google-health-recordings.js").remove(tx, event.auth.id, id);
      row.set("deleted", true);
      tx.save(row);
    });
    return event.json(200, { id });
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "PATCH",
  "/api/paideuo/calendar/sessions/{id}",
  (event) => {
    const dates = require(__hooks + "/calendar-dates.js");
    const { ownSession, sessionSchedule, state, statusFor, calendarTodayIn } = require(
      __hooks + "/calendar-sessions.js",
    );
    const { scheduledDate, revision } = event.requestInfo().body;
    const id = event.request.pathValue("id");
    if (!dates.parse(scheduledDate)) throw new BadRequestError("Choose a valid calendar date.");
    event.app.runInTransaction((tx) => {
      const row = ownSession(tx, id, event.auth.id);
      require(__hooks + "/program-model-v2-v1-guard.cjs").guard(
        tx,
        "paideuo_scheduled_sessions",
        row,
      );
      const today = calendarTodayIn(sessionSchedule(tx, row).getString("timezone"));
      if (statusFor(row, today) !== "planned") {
        throw new BadRequestError("Only planned sessions can be moved.");
      }
      if (row.getString("scheduled_date") === scheduledDate) return;
      if (today === null || scheduledDate < today) {
        throw new BadRequestError("Choose today or a future date in the session’s timezone.");
      }
      if (state(row, null).revision !== revision) {
        throw new BadRequestError("This session changed. Reopen it before rescheduling.");
      }
      row.set("scheduled_date", scheduledDate);
      row.set("manually_moved", true);
      tx.save(row);
    });
    return event.json(200, { id, scheduledDate });
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "PATCH",
  "/api/paideuo/calendar/sessions/{id}/prescription",
  (event) => {
    const { ownSession, sessionSchedule, state, statusFor, calendarTodayIn } = require(
      __hooks + "/calendar-sessions.js",
    );
    const { prescription, revision } = event.requestInfo().body;
    const id = event.request.pathValue("id");
    event.app.runInTransaction((tx) => {
      const row = ownSession(tx, id, event.auth.id);
      require(__hooks + "/program-model-v2-v1-guard.cjs").guard(
        tx,
        "paideuo_scheduled_sessions",
        row,
      );
      const today = calendarTodayIn(sessionSchedule(tx, row).getString("timezone"));
      if (statusFor(row, today) !== "planned") {
        throw new ApiError(409, "Only planned workouts can be edited.");
      }
      if (state(row, null).revision !== revision) {
        throw new ApiError(409, "This workout changed. Reopen it before editing.");
      }
      const previous = JSON.parse(row.getString("prescription_snapshot") || "{}");
      const snapshot = require(__hooks + "/workout-prescriptions.js")(
        prescription,
        previous.components ?? [],
      );
      row.set("prescription_snapshot", snapshot);
      row.set("manually_edited", true);
      tx.save(row);
    });
    return event.json(200, { id });
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "PATCH",
  "/api/paideuo/calendar/sessions/{id}/component-executions",
  (event) => {
    const body = event.requestInfo().body;
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => !["revision", "componentExecutions"].includes(key))
    )
      throw new BadRequestError("Only component outcomes can be corrected here.");
    return event.json(
      200,
      require(__hooks + "/component-execution-store.cjs").correct(event.app, event.auth.id, {
        ...body,
        id: event.request.pathValue("id"),
      }),
    );
  },
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "PATCH",
  "/api/paideuo/calendar/sessions/{id}/execution",
  (event) => {
    const { parse } = require(__hooks + "/calendar-dates.js");
    const {
      completionCollection,
      completionData,
      componentResultCollection,
      ownSession,
      sessionSchedule,
      state,
      statusFor,
      calendarTodayIn,
    } = require(__hooks + "/calendar-sessions.js");
    const { action, revision, completion, componentResults, componentExecutions } =
      event.requestInfo().body;
    const lifecycle = require(__hooks + "/component-execution-store.cjs");
    const transitions = {
      complete: ["planned", "completed"],
      "edit-completion": ["completed", "completed"],
      skip: ["planned", "skipped"],
      restore: ["skipped", "planned"],
    };
    if (
      typeof action !== "string" ||
      !Object.prototype.hasOwnProperty.call(transitions, action) ||
      typeof revision !== "string"
    ) {
      throw new BadRequestError("Choose a valid session action.");
    }
    const [from, to] = transitions[action];
    if (to !== "completed" && componentExecutions !== undefined)
      throw new BadRequestError(
        "Component outcomes are only accepted when completing or editing a workout.",
      );
    let result;
    event.app.runInTransaction((tx) => {
      const id = event.request.pathValue("id");
      const row = ownSession(tx, id, event.auth.id);
      require(__hooks + "/program-model-v2-v1-guard.cjs").guard(
        tx,
        "paideuo_scheduled_sessions",
        row,
      );
      const [record] = tx.findRecordsByFilter(completionCollection, "session = {:id}", "", 1, 0, {
        id,
      });
      const resultRecords = tx.findRecordsByFilter(
        componentResultCollection,
        "session = {:id}",
        "planned_position,id",
        0,
        0,
        { id },
      );
      const { parseResults, resultData } = require(__hooks + "/component-results.js");
      const currentResults = resultRecords.map(resultData);
      const timezone = sessionSchedule(tx, row).getString("timezone");
      const today = calendarTodayIn(timezone);
      const current = state(
        row,
        completionData(record),
        statusFor(row, today),
        currentResults,
        lifecycle.read(record),
      );
      if ((action === "complete" || action === "restore") && today === null) {
        throw new ApiError(503, "The workout’s timezone is unavailable on the server.");
      }
      const conflict = () => new ApiError(409, "This session changed. Reload it before saving.");
      const validateAgainstRevision = (validate) => {
        try {
          return validate();
        } catch (error) {
          if (current.revision !== revision && error instanceof BadRequestError) throw conflict();
          throw error;
        }
      };
      let details = null;
      let savedResults = currentResults;
      let savedExecutions = current.componentExecutions;
      if (to === "completed") {
        const {
          completedDate,
          actualDurationMin: manualDuration = null,
          sessionRpe = null,
          notes = "",
        } = completion ?? {};
        if (!parse(completedDate) || completedDate > today) {
          if (current.revision !== revision) throw conflict();
          throw new BadRequestError(
            "Choose a valid completion date through today in the session’s timezone.",
          );
        }
        const snapshot = JSON.parse(row.getString("prescription_snapshot"));
        if (componentExecutions !== undefined) {
          if (require(__hooks + "/training-prescription.cjs").isRestPrescription(snapshot))
            throw new BadRequestError("Rest workouts do not have component execution outcomes.");
          savedExecutions = validateAgainstRevision(() =>
            lifecycle.parse(componentExecutions, snapshot, action === "complete"),
          );
        }
        const { parseTiming, timingData } = require(__hooks + "/workout-timing.cjs");
        const timing =
          completion?.timing === undefined
            ? current.completion?.timing
            : validateAgainstRevision(() =>
                timingData(parseTiming(completion.timing, snapshot.components ?? [])),
              );
        const actualDurationMin = timing
          ? Math.round((timing.activeDurationMs ?? timing.stoppedAt - timing.startedAt) / 60000)
          : manualDuration;
        if (
          actualDurationMin !== null &&
          (!Number.isSafeInteger(actualDurationMin) || actualDurationMin < 0)
        ) {
          throw new BadRequestError(
            "Enter a nonnegative whole number of minutes or clear the duration.",
          );
        }
        if (
          sessionRpe !== null &&
          (!Number.isFinite(sessionRpe) || sessionRpe < 1 || sessionRpe > 10)
        ) {
          throw new BadRequestError("Enter a session RPE from 1 to 10 or clear it.");
        }
        if (typeof notes !== "string" || notes.length > 10000) {
          throw new BadRequestError("Completion notes must be 10,000 characters or fewer.");
        }
        const { parseLogs } = require(__hooks + "/aerobic-measurements.cjs");
        let aerobicMeasurements = current.completion?.aerobicMeasurements ?? [];
        if (completion?.aerobicMeasurements !== undefined) {
          const { benchmarkHistory, workOffset } = require(__hooks + "/aerobic-review.js");
          const components = snapshot.components ?? [];
          let previousSetup;
          const logs = validateAgainstRevision(() =>
            parseLogs(completion.aerobicMeasurements, components, aerobicMeasurements),
          );
          aerobicMeasurements = logs.map((log, index) => {
            if (log.protocol.kind !== "cycling_benchmark") return log;
            const component = components.find(({ key }) => key === log.componentKey);
            const section = timing?.sections.find(
              ({ target }) => target.kind === "component" && target.key === log.componentKey,
            );
            const seconds = section
              ? Math.floor(
                  ((section.activeDurationMs ?? section.stoppedAt - section.startedAt) -
                    workOffset(component)) /
                    1000,
                )
              : 0;
            if (log.benchmarkSeconds == null && seconds > 0) log.benchmarkSeconds = seconds;
            if (
              completion.aerobicMeasurements[index].benchmark === undefined &&
              (log.samples.length || log.benchmarkRpe !== null || log.benchmarkSeconds !== null)
            ) {
              const savedLog = current.completion?.aerobicMeasurements?.find(
                ({ componentKey }) => componentKey === log.componentKey,
              );
              if (savedLog?.protocol.kind === "cycling_benchmark") {
                log.benchmark = savedLog.benchmark;
                return log;
              }
              if (previousSetup === undefined) {
                const previous = benchmarkHistory(tx, event.auth.id, completedDate).find(
                  (attempt) => attempt.sessionId !== id,
                );
                previousSetup = previous?.log.benchmark ?? null;
              }
              log.benchmark = previousSetup;
            }
            return log;
          });
        }
        const { parseUnavailable } = require(__hooks + "/measurement-dispositions.cjs");
        details = {
          completedDate,
          actualDurationMin,
          sessionRpe,
          notes: notes.trim(),
          ...(timing ? { timing } : {}),
          ...(aerobicMeasurements.length ? { aerobicMeasurements } : {}),
        };
        const parsed = validateAgainstRevision(() =>
          parseResults(componentResults, snapshot, currentResults),
        );
        if (parsed !== undefined) savedResults = parsed;
        const unavailableMeasurements = validateAgainstRevision(() =>
          parseUnavailable(
            completion?.unavailableMeasurements ??
              (current.completion?.unavailableMeasurements ?? []).filter((value) => {
                if (value.measurement.scope !== "cue") return true;
                const component = snapshot.components?.find(
                  (c) => c.key === value.measurement.componentKey,
                );
                if (!component) return false;
                return require(__hooks + "/required-cues.cjs")
                  .reachedCueRequirements(
                    component,
                    details,
                    savedResults.find((r) => r.componentKey === component.key),
                  )
                  .some(
                    (c) =>
                      c.cueKey === value.measurement.cueKey && c.field === value.measurement.field,
                  );
              }),
            snapshot,
            details,
            savedResults,
          ),
        );
        if (unavailableMeasurements.length)
          details.unavailableMeasurements = unavailableMeasurements;
      }
      const { serialize } = require(__hooks + "/schedule-revisions.js");
      if (
        current.status === to &&
        (current.status === from || current.revision !== revision) &&
        serialize(current.completion) === serialize(details) &&
        serialize(current.componentResults) === serialize(savedResults) &&
        lifecycle.same(current.componentExecutions, savedExecutions)
      ) {
        result = current;
        return;
      }
      if (current.revision !== revision) throw conflict();
      if (action === "restore" && row.getString("scheduled_date") < today) {
        throw new BadRequestError("Past workouts can be marked complete.");
      }
      if (current.status !== from && !(action === "complete" && current.status === "skipped"))
        throw new BadRequestError("This action is unavailable for the current session status.");
      if (details) {
        const saved =
          record ?? new Record(tx.findCollectionByNameOrId(completionCollection), { session: id });
        saved.set("completed_date", details.completedDate);
        saved.set("actual_duration_min", details.actualDurationMin);
        saved.set("session_rpe", details.sessionRpe);
        saved.set("notes", details.notes);
        saved.set("timing", details.timing ?? null);
        saved.set("aerobic_measurements", details.aerobicMeasurements ?? null);
        saved.set("unavailable_measurements", details.unavailableMeasurements ?? null);
        if (componentExecutions !== undefined) saved.set(lifecycle.field, savedExecutions ?? null);
        tx.save(saved);
        if (componentResults !== undefined) {
          const desired = new Map(savedResults.map((result) => [result.componentKey, result]));
          const existing = new Map(
            resultRecords.map((result) => [result.getString("component_key"), result]),
          );
          for (const [key, result] of existing) {
            if (!desired.has(key)) tx.delete(result);
          }
          for (const values of savedResults) {
            const result =
              existing.get(values.componentKey) ??
              new Record(tx.findCollectionByNameOrId(componentResultCollection), {
                session: id,
                component_key: values.componentKey,
              });
            const snapshotComponents = JSON.parse(
              row.getString("prescription_snapshot"),
            ).components;
            const position = snapshotComponents.findIndex(
              (item) => item.key === values.componentKey,
            );
            result.set("planned_position", position + 1);
            result.set("name", snapshotComponents[position].name);
            result.set("completed", true);
            result.set("actual_duration_min", values.durationMin);
            result.set("sets_completed", values.sets);
            result.set("strength_sets", values.strengthSets ?? null);
            result.set("reps_completed", values.reps ?? "");
            result.set("actual_load", values.load);
            result.set("rpe", values.rpe);
            result.set("rounds", values.rounds);
            result.set("running_min", values.runningMin);
            result.set("walking_min", values.walkingMin);
            result.set("continuous_bout_min", values.continuousBoutMin);
            result.set("aerobic_modality", values.aerobicModality ?? "");
            result.set("notes", values.notes);
            result.set("observation", values.observation);
            tx.save(result);
          }
        }
      }
      row.set("status", to);
      tx.save(row);
      if (action === "complete" && details?.timing) {
        require(__hooks + "/google-health-matching.js").onComplete(
          tx,
          event.auth.id,
          details.timing,
        );
        require(__hooks + "/google-health-auto-sync.js").schedule(
          tx,
          event.auth.id,
          id,
          details.timing,
        );
      }
      result = state(row, details, to, savedResults, savedExecutions);
    });
    return event.json(200, result);
  },
  $apis.requireAuth("paideuo_users"),
);
