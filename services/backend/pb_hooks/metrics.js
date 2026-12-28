const day = 86_400_000;
const week = 7 * day;
const lastDate = Date.parse("9999-12-31");
const dateKey = (value) => new Date(value).toISOString().slice(0, 10);
const monday = (value) => value - ((new Date(value).getUTCDay() + 6) % 7) * day;
const windowFor = (start, end) => ({
  start: dateKey(start),
  end: dateKey(Math.min(end, lastDate)),
});
const weekWindow = (start) => windowFor(start, start + 6 * day);

const averageNutritionFields = [
  "calories",
  "proteinGrams",
  "morningWeightKg",
  "hunger",
  "digestion",
  "energy",
  "trainingRecovery",
];
const nutritionMetricKeys = [...averageNutritionFields, "skippedMeals", "mealTiming"];

const summarizeValues = (entries, read, average = true) => {
  let sum = 0;
  let count = 0;
  for (const entry of entries) {
    const value = read(entry);
    if (!Number.isFinite(value)) continue;
    sum += value;
    count++;
  }
  return { value: count ? (average ? sum / count : sum) : null, count };
};

const summarize = (sessions, entries, window) => {
  const { calculate } = require(__hooks + "/compliance.js");
  const { sessionLoad } = require(__hooks + "/training-load.js");
  const checkIns = window
    ? entries.filter(({ date }) => date >= window.start && date <= window.end)
    : [];
  let load = null;
  let measuredLoad = 0;
  let rpeSum = 0;
  let measuredRpe = 0;
  for (const session of sessions) {
    if (session.status !== "completed") continue;
    const rpe = session.completion?.sessionRpe;
    if (rpe != null) {
      rpeSum += rpe;
      measuredRpe++;
    }
    const value = sessionLoad(session.completion, session.prescription);
    if (value === null) continue;
    load = (load ?? 0) + value;
    measuredLoad++;
  }
  const recovery = {};
  for (const key of ["sleepHours", "fatigue", "soreness"]) {
    const { value: mean, count } = summarizeValues(checkIns, (entry) => entry[key]);
    recovery[key] = { mean, count };
  }
  const nutritionMeasurements = Object.fromEntries(
    averageNutritionFields.map((key) => [key, summarizeValues(checkIns, (entry) => entry[key])]),
  );
  nutritionMeasurements.skippedMeals = summarizeValues(
    checkIns,
    (entry) => entry.skippedMeals,
    false,
  );
  nutritionMeasurements.mealTiming = summarizeValues(
    checkIns,
    (entry) => (entry.mealTiming?.trim() ? 1 : null),
    false,
  );
  const nutrition = { adequate: 0, likely_insufficient: 0, unsure: 0 };
  for (const { nutritionAdequacy } of checkIns) {
    if (Object.hasOwn(nutrition, nutritionAdequacy)) nutrition[nutritionAdequacy]++;
  }
  const total = {
    compliance: calculate(sessions),
    componentAdherence: require(__hooks + "/component-adherence.cjs").componentAdherence(sessions),
    load,
    measuredLoad,
    recovery,
    nutrition,
    nutritionMeasurements,
    averageRpe: measuredRpe ? rpeSum / measuredRpe : null,
    measuredRpe,
  };
  return {
    ...total,
    normalization: require(__hooks + "/program-model-v2-review-evidence.cjs").normalize(
      total,
      window,
    ),
  };
};

const sourceGroups = (tx, programId, start, sessions) => {
  const blocks = new Map();
  let offset = 0;
  const rows = tx.findRecordsByFilter(
    "paideuo_blocks",
    "program = {:programId}",
    "position,id",
    0,
    0,
    { programId },
  );
  const weeks = tx.findRecordsByFilter(
    "paideuo_program_weeks",
    "block.program = {:programId}",
    "position,id",
    0,
    0,
    { programId },
  );
  for (const row of rows) {
    const duration = row.getInt("duration_weeks");
    const blockStart = start + offset * week;
    const block = {
      id: row.id,
      label: row.getString("name"),
      durationWeeks: duration,
      window:
        blockStart <= lastDate ? windowFor(blockStart, blockStart + duration * week - day) : null,
      weeks: new Map(),
      sessions: [],
    };
    for (const item of weeks) {
      if (item.getString("block") !== row.id) continue;
      const position = item.getInt("position");
      const weekStart = blockStart + (position - 1) * week;
      const label = item.getString("label");
      block.weeks.set(item.id, {
        id: item.id,
        position,
        label: `Week ${position}${label ? " · " + label : ""}`,
        window: weekStart <= lastDate ? weekWindow(weekStart) : null,
        sessions: [],
      });
    }
    blocks.set(row.id, block);
    offset += duration;
  }

  for (const session of sessions) {
    const source = session.source;
    if (!source) continue;
    if (!blocks.has(source.blockId)) {
      blocks.set(source.blockId, {
        id: source.blockId,
        label: source.blockName + " · Historical",
        durationWeeks: null,
        window: null,
        weeks: new Map(),
        sessions: [],
      });
    }
    const block = blocks.get(source.blockId);
    block.sessions.push(session);
    if (!block.weeks.has(source.weekId)) {
      block.weeks.set(source.weekId, {
        id: source.weekId,
        position: source.weekPosition,
        label: `Week ${source.weekPosition}${source.weekLabel ? " · " + source.weekLabel : ""} · Historical`,
        window: null,
        sessions: [],
      });
    }
    block.weeks.get(source.weekId).sessions.push(session);
  }
  return { blocks, window: offset ? windowFor(start, start + offset * week - day) : null };
};

// Migrated historical reviews keep their original block/week IDs and attribution.
// For live executions, the audited cycle assignment determines the period.
const migratedSourceGroups = (tx, programId, workspace, sessions) => {
  const runtime = sessions.filter((s) => s.id.startsWith("v2-runtime:"));
  const history = sessions.filter((s) => !s.id.startsWith("v2-runtime:"));
  const source = sourceGroups(tx, programId, Date.parse(workspace.anchor.startLocalDate), history);
  source.window = { start: workspace.anchor.startLocalDate, end: workspace.anchor.endLocalDate };
  const assigned = new Set();
  const phaseWindows = new Map();
  for (const cycle of workspace.cycles) {
    const blockId = cycle.phaseKey?.match(/^legacy-block-(.+)-instance$/)?.[1];
    const weekId = cycle.key.match(/^legacy-week-(.+)-instance$/)?.[1];
    const block = source.blocks.get(blockId);
    const period = block?.weeks.get(weekId);
    if (!block || !period) throw new ApiError(409, "Migrated analysis requires reconciliation.");
    const window = { start: cycle.startLocalDate, end: cycle.endLocalDate };
    period.window = window;
    if (!phaseWindows.has(blockId)) phaseWindows.set(blockId, { ...window });
    else phaseWindows.get(blockId).end = window.end;
    const ids = new Set(cycle.assignments.map((a) => "v2-runtime:" + a.executionId));
    for (const session of runtime.filter((s) => ids.has(s.id))) {
      if (assigned.has(session.id))
        throw new ApiError(409, "Migrated analysis requires reconciliation.");
      assigned.add(session.id);
      block.sessions.push(session);
      period.sessions.push(session);
    }
  }
  for (const [blockId, window] of phaseWindows) source.blocks.get(blockId).window = window;
  if (assigned.size !== runtime.length)
    throw new ApiError(409, "Migrated analysis requires reconciliation.");
  return source;
};

const readSessions = (tx, sessionFilter, params, bySchedule) => {
  const {
    completionCollection,
    componentResultCollection,
    completionData,
    statusFor,
    todayIn,
  } = require(__hooks + "/calendar-sessions.js");
  const rows = tx.findRecordsByFilter(
    "paideuo_scheduled_sessions",
    "deleted = false && (" + sessionFilter("") + ")",
    "scheduled_date,slot_position,schedule,source_prescription_id,id",
    0,
    0,
    params,
  );
  const completions = tx.findRecordsByFilter(
    completionCollection,
    sessionFilter("session."),
    "",
    0,
    0,
    params,
  );
  const bySession = new Map(completions.map((row) => [row.getString("session"), row]));
  const { resultData } = require(__hooks + "/component-results.js");
  const resultsBySession = new Map(rows.map(({ id }) => [id, []]));
  if (rows.length) {
    const results = tx.findRecordsByFilter(
      componentResultCollection,
      "completed = true && session.deleted = false && (" + sessionFilter("session.") + ")",
      "session,planned_position,id",
      0,
      0,
      params,
    );
    for (const record of results) {
      resultsBySession.get(record.getString("session"))?.push(resultData(record));
    }
  }
  const now = new DateTime();
  const oneOffToday = new Map();
  const v2 = require(__hooks + "/program-model-v2-calendar-read.cjs").reader(tx, params.owner);
  return rows.map((row) => {
    const snapshot = JSON.parse(row.getString("prescription_snapshot"));
    const completionRecord = bySession.get(row.id);
    const completion = completionRecord ? completionData(completionRecord) : undefined;
    const scheduleId = row.getString("schedule");
    let today = bySchedule.get(scheduleId);
    if (!scheduleId) {
      const timezone = row.getString("timezone");
      if (!oneOffToday.has(timezone)) oneOffToday.set(timezone, todayIn(timezone, now));
      today = oneOffToday.get(timezone);
    }
    const projected = v2.project(row, {
      id: row.id,
      scheduledDate: row.getString("scheduled_date"),
      today,
      status: statusFor(row, today),
      source: JSON.parse(row.getString("source_attribution") || "null"),
      planned: snapshot.plannedDurationMin ?? null,
      plannedIntensity: snapshot.plannedIntensity ?? null,
      actual: completion?.actualDurationMin ?? null,
      completion,
      prescription: snapshot,
      componentResults: resultsBySession.get(row.id),
    });
    // Native/migrated receipt authority owns its projected outcomes. Only
    // writable/retained legacy rows read their original completion field.
    const outcomes =
      projected.status === "completed" && !projected.id.startsWith("v2-runtime:")
        ? require(__hooks + "/component-execution-store.cjs").read(
            completionRecord,
            projected.prescription,
          )
        : projected.componentExecutions;
    return {
      ...projected,
      ...(outcomes === undefined ? {} : { componentExecutions: outcomes }),
      planned: projected.prescription.plannedDurationMin ?? null,
      plannedIntensity: projected.prescription.plannedIntensity ?? null,
      actual: projected.completion?.actualDurationMin ?? null,
    };
  });
};

const readCheckIns = (tx, owner, window) => {
  const { entryData } = require(__hooks + "/daily-check-ins.js");
  return window
    ? tx
        .findRecordsByFilter(
          "paideuo_daily_recovery",
          "owner = {:owner} && date >= {:start} && date <= {:end}",
          "date",
          0,
          0,
          { owner, ...window },
        )
        .map(entryData)
    : [];
};

const dailyBreakdown = (entries, window) => {
  const days = [];
  if (!window) return days;
  for (let cursor = Date.parse(window.start); cursor <= Date.parse(window.end); cursor += day) {
    const period = windowFor(cursor, cursor);
    days.push({ id: period.start, label: "", window: period, ...summarize([], entries, period) });
  }
  return days;
};

const compareBlocks = (event, query) => {
  const { todayFor } = require(__hooks + "/schedule-revisions.js");
  const owner = event.auth.id;
  const leftBlock = query.get("leftBlock");
  const rightBlock = query.get("rightBlock");
  if (!leftBlock || !rightBlock || leftBlock === rightBlock) {
    throw new BadRequestError("Choose two distinct blocks.");
  }
  let result;
  event.app.runInTransaction((tx) => {
    const programs = new Map();
    result = [
      [query.get("leftProgram"), leftBlock],
      [query.get("rightProgram"), rightBlock],
    ].map(([programId, blockId]) => {
      if (!programs.has(programId)) {
        const [schedule] = tx.findRecordsByFilter(
          "paideuo_program_schedules",
          'program = {:programId} && program.owner = {:owner} && (program.status = "completed" || program.status = "archived")',
          "",
          1,
          0,
          { programId, owner },
        );
        if (!schedule) throw new NotFoundError("Historical program not found.");
        const sessions = readSessions(
          tx,
          (prefix) => `${prefix}schedule = {:scheduleId}`,
          { scheduleId: schedule.id, owner },
          new Map([[schedule.id, todayFor(schedule)]]),
        );
        const { blocks } = sourceGroups(
          tx,
          programId,
          Date.parse(schedule.getString("start_date")),
          sessions,
        );
        programs.set(programId, blocks);
      }
      const block = programs.get(programId).get(blockId);
      if (!block) throw new NotFoundError("Historical block not found.");
      const entries = readCheckIns(tx, owner, block.window);
      return {
        durationWeeks: block.durationWeeks,
        id: block.id,
        label: block.label,
        window: block.window,
        ...summarize(block.sessions, entries, block.window),
        weeks: [...block.weeks.values()]
          .sort((a, b) => a.position - b.position)
          .map(({ id, position, label, window, sessions }) => ({
            id,
            position,
            label,
            window,
            ...summarize(sessions, entries, window),
          })),
      };
    });
  });
  return event.json(200, result);
};

const report = (event, { owner = event.auth.id, includeFoodNutrition = true } = {}) => {
  const { parse } = require(__hooks + "/calendar-dates.js");
  const { todayFor } = require(__hooks + "/schedule-revisions.js");
  const query = event.request.url.query();
  const view = query.get("view");
  const programId = query.get("program");
  const analysis = query.get("analysis") === "true" && event.auth?.id === owner;
  const focus = analysis ? query.get("focus") : "";
  if (focus && !["strength", "aerobic"].includes(focus))
    throw new BadRequestError("Choose a valid analysis focus.");
  if (view === "compare" && event.auth?.id === owner) return compareBlocks(event, query);
  if (!["weekly", "block", "program", "custom"].includes(view)) {
    throw new BadRequestError("Choose a metrics view.");
  }
  if ((view === "block" || view === "program") && !programId) {
    throw new BadRequestError("Choose a scheduled program.");
  }
  if (includeFoodNutrition)
    require(__hooks + "/nutrition-rate-limit.cjs").reserve(event.app, owner);

  let result;
  event.app.runInTransaction((tx) => {
    const scheduleFilter =
      "program.owner = {:owner}" + (programId ? " && program = {:programId}" : "");
    const params = { owner, programId };
    const schedules = tx.findRecordsByFilter(
      "paideuo_program_schedules",
      scheduleFilter,
      "",
      0,
      0,
      params,
    );
    const [schedule] = schedules;
    const migrated =
      programId && schedule
        ? require(__hooks + "/program-model-v2-calendar-read.cjs")
            .reader(tx, owner)
            .planning()
            .find((entry) => entry.programId === programId)
        : null;
    const dated = view === "custom" || view === "weekly";
    const native = require(__hooks + "/program-model-v2-native-calendar.cjs");
    const nativeSessions =
      dated || (programId && !schedule) ? native.read(tx, { owner, programId }) : [];
    if (programId && !schedule) {
      if (!nativeSessions.length) throw new NotFoundError("Program schedule not found.");
      // Native periods use audited publication boundaries, not V1 weeks.
    }
    const startDate = query.get("start");
    const endDate = query.get("end");
    let start = parse(startDate)?.getTime();
    let end = parse(endDate)?.getTime();
    if (view === "weekly" && !startDate && schedule) {
      const programStart = Date.parse(
        migrated?.workspace.anchor.startLocalDate ?? schedule.getString("start_date"),
      );
      const blocks = tx.findRecordsByFilter("paideuo_blocks", "program = {:programId}", "", 0, 0, {
        programId,
      });
      const duration = blocks.reduce((total, block) => total + block.getInt("duration_weeks"), 0);
      const programEnd = migrated
        ? Date.parse(migrated.workspace.anchor.endLocalDate)
        : Math.min(programStart + Math.max(0, duration * week - day), lastDate);
      const today = Date.parse(todayFor(schedule));
      start = Math.max(programStart, Math.min(today, programEnd));
    }
    if (view === "weekly" && !startDate && !schedule && programId && nativeSessions.length) {
      const { calendarTodayIn } = require(__hooks + "/calendar-sessions.js");
      const first = Date.parse(nativeSessions[0].scheduledDate);
      const last = Date.parse(nativeSessions[nativeSessions.length - 1].scheduledDate);
      const today = Date.parse(calendarTodayIn(nativeSessions[0].timezone));
      if (Number.isFinite(today)) start = Math.max(first, Math.min(today, last));
    }
    if (view === "weekly" && start !== undefined) {
      start = monday(start);
      end = Math.min(start + 6 * day, lastDate);
    }
    if (
      dated &&
      (start === undefined || end === undefined || start > end || end - start >= 366 * day)
    ) {
      throw new BadRequestError("Choose valid dates spanning at most 366 days.");
    }

    const bySchedule = new Map(schedules.map((row) => [row.id, todayFor(row)]));
    const { ownerFilter } = require(__hooks + "/calendar-sessions.js");
    const sessionFilter = (prefix) =>
      ownerFilter(prefix) +
      (programId ? ` && ${prefix}schedule.program = {:programId}` : "") +
      (dated ? ` && ${prefix}scheduled_date >= {:start} && ${prefix}scheduled_date <= {:end}` : "");
    if (dated) Object.assign(params, windowFor(start, end));
    const allSessions = readSessions(tx, sessionFilter, params, bySchedule);
    if (dated || (programId && !schedule)) {
      const { calendarTodayIn } = require(__hooks + "/calendar-sessions.js");
      const todayByTimezone = new Map();
      for (const session of nativeSessions) {
        if (dated && (session.scheduledDate < params.start || session.scheduledDate > params.end))
          continue;
        if (!todayByTimezone.has(session.timezone))
          todayByTimezone.set(session.timezone, calendarTodayIn(session.timezone));
        allSessions.push({
          ...native.enrich(session),
          today: todayByTimezone.get(session.timezone),
          source: null,
          planned: session.prescription.plannedDurationMin ?? null,
          plannedIntensity: session.prescription.plannedIntensity ?? null,
          actual: session.completion?.actualDurationMin ?? null,
        });
      }
      if (new Set(allSessions.map((session) => session.id)).size !== allSessions.length)
        throw new ApiError(409, "Metrics execution identities require reconciliation.");
    }
    const { analysisEvidence, matchesAnalysisFocus } = require(__hooks + "/analysis-evidence.cjs");
    const sessions = focus
      ? allSessions.filter((session) => matchesAnalysisFocus(session, focus))
      : allSessions;

    let groups;
    let trackBasis = migrated
      ? { plan: migrated.plan, workspace: migrated.workspace, native: false }
      : null;
    let totalSessions = sessions;
    let window;
    let blocks = [];
    let block = null;
    if (dated) {
      window = windowFor(start, end);
      groups = [];
      for (let cursor = monday(start); cursor <= end; cursor += week) {
        const period = windowFor(Math.max(start, cursor), Math.min(end, cursor + 6 * day));
        groups.push({
          id: period.start,
          label: "",
          window: period,
          sessions: sessions.filter(
            ({ scheduledDate }) => scheduledDate >= period.start && scheduledDate <= period.end,
          ),
        });
      }
    } else if (!schedule) {
      const selection = require(__hooks + "/program-model-v2-native-read.cjs").read(
        tx,
        programId,
        owner,
      );
      const workspace = require(__hooks + "/program-model-v2-published-workspace.cjs").workspace(
        tx,
        programId,
        owner,
        selection.plan,
      );
      trackBasis = { plan: selection.plan, workspace, native: true };
      const source = require(__hooks + "/program-model-v2-analysis-periods.cjs").group(
        workspace,
        sessions,
      );
      blocks = source.blocks;
      if (view === "program") {
        window = source.window;
        groups = blocks;
      } else {
        const today = require(__hooks + "/calendar-sessions.js").calendarTodayIn(
          workspace.anchor.timezone,
        );
        const requested = query.get("block");
        block =
          blocks.find((b) => b.id === requested) ??
          blocks.find((b) => b.window.start <= today && today <= b.window.end) ??
          (today > source.window.end ? blocks[blocks.length - 1] : blocks[0]);
        window = block.window;
        totalSessions = block.sessions;
        groups = block.cycles;
      }
    } else {
      const source = migrated
        ? migratedSourceGroups(tx, programId, migrated.workspace, sessions)
        : sourceGroups(tx, programId, Date.parse(schedule.getString("start_date")), sessions);
      blocks = [...source.blocks.values()];
      if (view === "program") {
        window = source.window;
        groups = blocks;
      } else {
        block =
          source.blocks.get(query.get("block")) ??
          (query.get("analysis") === "true"
            ? blocks.find(
                (b) =>
                  b.window &&
                  b.window.start <= todayFor(schedule) &&
                  b.window.end >= todayFor(schedule),
              )
            : undefined) ??
          blocks[0];
        window = block?.window ?? null;
        totalSessions = block?.sessions ?? [];
        groups = [...(block?.weeks.values() ?? [])].sort((a, b) => a.position - b.position);
      }
    }

    const entries = readCheckIns(tx, owner, window);
    const days = view === "weekly" ? dailyBreakdown(entries, window) : [];
    const { readDailyNutrition } = require(__hooks + "/nutrition.cjs");
    const { summarizeFoodNutrition } = require(__hooks + "/nutrition-metrics.cjs");
    const nutritionDays =
      includeFoodNutrition && window
        ? readDailyNutrition(tx, owner, {
            startDate: window.start,
            endDate: window.end,
            programId,
          }).days
        : [];
    const foodNutrition = (period) =>
      includeFoodNutrition
        ? {
            foodNutrition: period
              ? summarizeFoodNutrition(
                  nutritionDays.filter(({ date }) => date >= period.start && date <= period.end),
                )
              : null,
          }
        : {};
    const evidence = require(__hooks + "/program-model-v2-review-evidence.cjs");
    result = {
      days,
      ...(trackBasis
        ? {
            protectedRestDays: evidence.protectedRestDays(trackBasis.workspace, window),
            trackEvidence: evidence.trackEvidence(
              trackBasis.plan,
              trackBasis.workspace,
              totalSessions,
              { native: trackBasis.native },
            ),
          }
        : {}),
      ...(includeFoodNutrition && {
        nutritionDays: nutritionDays.map((day) => ({
          ...day,
          foodNutrition: summarizeFoodNutrition([day]),
        })),
      }),
      window,
      blockId: block?.id ?? null,
      blocks: blocks.map(({ id, label }) => ({ id, label })),
      unassigned:
        view === "program" && schedule ? sessions.filter(({ source }) => !source).length : 0,
      total: { ...summarize(totalSessions, entries, window), ...foodNutrition(window) },
      ...(analysis
        ? { analysis: analysisEvidence(totalSessions), analysisFocus: focus || null }
        : {}),
      periods: groups.map(({ id, label, window: period, sessions }) => ({
        id,
        ...(view === "block" && !schedule ? { reviewId: evidence.reviewId(id, period) } : {}),
        ...(trackBasis
          ? {
              protectedRestDays: evidence.protectedRestDays(trackBasis.workspace, period),
              trackEvidence: evidence.trackEvidence(
                trackBasis.plan,
                trackBasis.workspace,
                sessions,
                { native: trackBasis.native },
              ),
            }
          : {}),
        label,
        window: period,
        ...summarize(sessions, entries, period),
        ...foodNutrition(period),
      })),
    };
  });
  return event.json(200, result);
};

// oxlint-disable-next-line import/no-commonjs
module.exports = {
  report,
  readSessions,
  readCheckIns,
  sourceGroups,
  migratedSourceGroups,
  summarize,
  dailyBreakdown,
  nutritionMetricKeys,
};
