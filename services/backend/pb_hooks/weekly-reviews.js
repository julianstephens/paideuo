const collection = "paideuo_weekly_reviews";
const noteFields = {
  worked: "worked",
  didNotWork: "did_not_work",
  recoveryObservations: "recovery_observations",
  adjustments: "adjustments",
};

const ownProgram = (db, id, owner) => {
  const [program] = db.findRecordsByFilter(
    "paideuo_programs",
    "id = {:id} && owner = {:owner}",
    "",
    1,
    0,
    { id, owner },
  );
  if (!program) throw new NotFoundError("Program not found.");
  return program;
};

const isCycleReview = (id) => /^v2-cycle:[a-f0-9]{64}$/.test(id);

const savedContext = (review) => {
  const start = review.getString("start_date");
  return {
    weekId: review.getString("source_week"),
    ...(isCycleReview(review.getString("source_week")) ? { periodKind: "cycle" } : {}),
    blockId: review.getString("source_block"),
    label: review.getString("week_label"),
    blockLabel: review.getString("block_label"),
    window: start ? { start, end: review.getString("end_date") } : null,
  };
};

const contextFor = (block, week) => ({
  weekId: week.id,
  ...(isCycleReview(week.id) ? { periodKind: "cycle" } : {}),
  blockId: block.id,
  label: week.label,
  blockLabel: block.label,
  window: week.window,
});

// Resolve the same audited groups used by metrics. Legacy week identities
// stay stable for migrated programs, including retained history.
const reviewGroups = (tx, programId, owner) => {
  const { sourceGroups, migratedSourceGroups, readSessions } = require(__hooks + "/metrics.js");
  const { todayFor } = require(__hooks + "/schedule-revisions.js");
  const [schedule] = tx.findRecordsByFilter(
    "paideuo_program_schedules",
    "program = {:programId}",
    "",
    1,
    0,
    { programId },
  );
  if (schedule) {
    const sessions = readSessions(
      tx,
      (prefix) => prefix + "schedule = {:schedule}",
      { schedule: schedule.id, owner },
      new Map([[schedule.id, todayFor(schedule)]]),
    );
    const migrated = require(__hooks + "/program-model-v2-calendar-read.cjs")
      .reader(tx, owner)
      .planning()
      .find((entry) => entry.programId === programId);
    const source = migrated
      ? migratedSourceGroups(tx, programId, migrated.workspace, sessions)
      : sourceGroups(tx, programId, Date.parse(schedule.getString("start_date")), sessions);
    return {
      ...source,
      trackBasis: migrated
        ? { plan: migrated.plan, workspace: migrated.workspace, native: false }
        : null,
    };
  }
  try {
    tx.findCollectionByNameOrId("paideuo_v2_native_authority");
  } catch {
    return { blocks: new Map(), trackBasis: null };
  }
  const native = require(__hooks + "/program-model-v2-native-read.cjs");
  const selection = native.read(tx, programId, owner);
  const sessions = selection
    ? require("./program-model-v2-native-calendar.cjs").read(tx, { owner, programId })
    : null;
  if (!sessions?.length) return { blocks: new Map(), trackBasis: null };
  const workspace = require(__hooks + "/program-model-v2-published-workspace.cjs").workspace(
    tx,
    programId,
    owner,
    selection.plan,
  );
  const { calendarTodayIn } = require(__hooks + "/calendar-sessions.js");
  const projected = sessions.map((session) => ({
    ...session,
    today: calendarTodayIn(session.timezone),
    planned: session.prescription.plannedDurationMin ?? null,
    plannedIntensity: session.prescription.plannedIntensity ?? null,
    actual: session.completion?.actualDurationMin ?? null,
  }));
  const source = require(__hooks + "/program-model-v2-analysis-periods.cjs").group(
    workspace,
    projected,
  );
  const { reviewId } = require(__hooks + "/program-model-v2-review-evidence.cjs");
  // Namespace the durable key; do not overload a V1 source week ID or depend
  // on the current date/label. The existing review storage accepts opaque IDs.
  const blocks = new Map(
    source.blocks.map((block) => {
      const id = reviewId(block.id);
      return [
        id,
        {
          ...block,
          id,
          weeks: new Map(
            block.cycles.map((c) => {
              const key = reviewId(c.id, c.window);
              return [key, { ...c, id: key }];
            }),
          ),
        },
      ];
    }),
  );
  return { blocks, trackBasis: { plan: selection.plan, workspace, native: true } };
};

const list = (event) => {
  const programId = event.request.pathValue("programId");
  const owner = event.auth.id;
  let result;
  event.app.runInTransaction((tx) => {
    ownProgram(tx, programId, owner);
    const rows = tx.findRecordsByFilter(
      collection,
      "program = {:programId}",
      "-start_date,-updated",
      0,
      0,
      { programId },
    );
    if (!rows.length) {
      result = [];
      return;
    }
    const { blocks } = reviewGroups(tx, programId, owner);
    const current = new Map();
    for (const block of blocks.values())
      for (const week of block.weeks.values())
        if (week.window) current.set(week.id, contextFor(block, week));
    result = rows.map((row) => {
      const saved = savedContext(row);
      // Cycle notes retain the original reviewed boundary even if a later
      // structural revision changes the date range.
      return {
        ...(isCycleReview(saved.weekId) ? saved : (current.get(saved.weekId) ?? saved)),
        updated: row.getString("updated"),
      };
    });
  });
  return event.json(200, result);
};

const detail = (event) => {
  const programId = event.request.pathValue("programId");
  const weekId = event.request.pathValue("weekId");
  const owner = event.auth.id;
  const saving = event.request.method === "PUT";
  const body = saving ? event.requestInfo().body : null;
  const { readCheckIns, summarize, dailyBreakdown } = require(__hooks + "/metrics.js");
  let result;
  event.app.runInTransaction((tx) => {
    const program = ownProgram(tx, programId, owner);
    const [stored] = tx.findRecordsByFilter(
      collection,
      "program = {:programId} && source_week = {:weekId}",
      "",
      1,
      0,
      { programId, weekId },
    );
    const { blocks, trackBasis } = reviewGroups(tx, programId, owner);
    const block = [...blocks.values()].find(({ weeks }) => weeks.has(weekId));
    let week = block?.weeks.get(weekId);
    if (!stored && !week) throw new NotFoundError("Scheduled week not found.");

    const saved = stored ? savedContext(stored) : null;
    if (
      saved &&
      isCycleReview(weekId) &&
      (week?.window?.start !== saved.window?.start || week?.window?.end !== saved.window?.end)
    )
      week = undefined;
    const context = week?.window || !saved ? contextFor(block, week) : saved;
    let record = stored;
    if (saving) {
      record ??= new Record(tx.findCollectionByNameOrId(collection), {
        program: programId,
        source_week: weekId,
      });
      record.set("source_block", context.blockId);
      record.set("week_label", context.label);
      record.set("block_label", context.blockLabel);
      record.set("start_date", context.window?.start ?? "");
      record.set("end_date", context.window?.end ?? "");
      for (const [key, field] of Object.entries(noteFields)) {
        const value = body[key] === undefined ? "" : body[key];
        if (typeof value !== "string" || value.length > 10000) {
          throw new BadRequestError("Each review note must be text of 10,000 characters or fewer.");
        }
        record.set(field, value);
      }
      tx.save(record);
    }
    const editorBlock = blocks.get(context.blockId);
    const entries = readCheckIns(tx, owner, context.window);
    const movementObservations = (week?.sessions ?? []).flatMap((session) =>
      (session.componentResults ?? [])
        .filter((result) => result.observation)
        .map((result) => ({
          sessionId: session.id,
          sessionDate: session.scheduledDate,
          componentKey: result.componentKey,
          componentName:
            session.prescription?.components?.find(
              (component) => component.key === result.componentKey,
            )?.name ?? "Workout component",
          ...result.observation,
        })),
    );
    const weekSessions = week?.sessions ?? [];
    const total = summarize(weekSessions, entries, context.window);
    const { progression } = require(__hooks + "/gpp-progression.js");
    result = {
      ...context,
      programName: isCycleReview(weekId)
        ? require(__hooks + "/program-model-v2-lifecycle.cjs").metadata(tx, program).name
        : program.getString("name"),
      editorAvailable: !isCycleReview(weekId) && Boolean(editorBlock?.window),
      ...(trackBasis && week
        ? {
            protectedRestDays: require(
              __hooks + "/program-model-v2-review-evidence.cjs",
            ).protectedRestDays(trackBasis.workspace, context.window),
            trackEvidence: require(__hooks + "/program-model-v2-review-evidence.cjs").trackEvidence(
              trackBasis.plan,
              trackBasis.workspace,
              weekSessions,
              { native: trackBasis.native },
            ),
          }
        : {}),
      updated: record?.getString("updated") ?? null,
      notes: Object.fromEntries(
        Object.entries(noteFields).map(([key, field]) => [key, record?.getString(field) ?? ""]),
      ),
      total,
      analysis: require(__hooks + "/analysis-evidence.cjs").analysisEvidence(weekSessions),
      trainingAvailable: Boolean(week),
      days: dailyBreakdown(entries, context.window),
      movementObservations,
      progression: progression(weekSessions),
      aerobicMeasurements: require(__hooks + "/aerobic-review.js").aerobicReview(
        tx,
        owner,
        weekSessions,
      ),
      dataCoverage: {
        scheduledSessions: total.compliance.required.scheduled,
        completedSessions: total.compliance.required.completed,
        recoveryDays: weekSessions.length
          ? entries.filter(
              ({ date }) =>
                context.window && date >= context.window.start && date <= context.window.end,
            ).length
          : 0,
      },
    };
  });
  return event.json(200, result);
};

// oxlint-disable-next-line import/no-commonjs
module.exports = { list, detail };
