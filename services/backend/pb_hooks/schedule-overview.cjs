/* oxlint-disable import/no-commonjs */
// Display-only wire model. It never grants execution/download/revision
// authority, and it intentionally omits prescriptions and result evidence.
// All cards, compliance totals and cycle labels use one read transaction.
const calendar = require("./calendar-range.cjs");
const fail = () => {
  throw new ApiError(409, "Schedule context requires reconciliation.");
};
const periods = ["am", "midday", "pm"];
// Infer only an unambiguous, delimited title prefix for existing prescriptions.
// A composed title may have conflicting members; leave it flexible.
const period = ({ prescription }) => {
  if (periods.includes(prescription.trainingPeriod)) return prescription.trainingPeriod;
  if (prescription.title?.includes(" / ")) return null;
  return (
    /^\s*(am|midday|pm)\s*(?:·|:|[-–—])\s*\S/i.exec(prescription.title ?? "")?.[1].toLowerCase() ??
    null
  );
};
const rank = (card) =>
  card.status === "rest" || card.sessionType === "rest"
    ? periods.length + 1
    : card.trainingPeriod == null
      ? periods.length
      : periods.indexOf(card.trainingPeriod);

const card = (session, context = null) => {
  const prescription = session.prescription;
  return {
    id: session.id,
    revision: session.revision,
    programId: session.programId,
    programName: session.programName,
    scheduledDate: session.scheduledDate,
    originalDate: session.originalDate,
    timezone: session.timezone,
    manuallyMoved: session.manuallyMoved,
    status: session.status,
    title: prescription.title,
    sessionType: prescription.sessionType,
    optional: prescription.optional === true,
    trainingPeriod: period(session),
    plannedDurationMin: prescription.plannedDurationMin ?? null,
    plannedDurationMax: prescription.plannedDurationMax ?? null,
    plannedRpeMin: prescription.plannedRpeMin ?? null,
    plannedRpeMax: prescription.plannedRpeMax ?? null,
    plannedIntensity: prescription.plannedIntensity ?? null,
    completedDate: session.completion?.completedDate ?? null,
    actualDurationMin: session.completion?.actualDurationMin ?? null,
    sessionRpe: session.completion?.sessionRpe ?? null,
    sessionLoad: session.sessionLoad ?? null,
    measurementState: session.measurementCompleteness?.state ?? null,
    cycleKey: context?.cycle.key ?? null,
    tracks: context?.tracks ?? [],
  };
};

const context = (db, params, range, migrated, recoverySnapshots) => {
  const { owner, start, end } = params;
  const lifecycle = require("./program-model-v2-lifecycle.cjs");
  const programs = new Map(
    db
      .findRecordsByFilter("paideuo_programs", "owner = {:owner}", "id", 0, 0, { owner })
      .map((program) => [program.id, program]),
  );
  const represented = range.native.represented;
  const entries = new Map();
  const activeIds = new Set();
  const add = (programId, workspace, name, source, active) => {
    const program = programs.get(programId);
    if (!program || entries.has(programId)) fail();
    const status = lifecycle.status(db, program);
    if (active && !["completed", "archived"].includes(status)) activeIds.add(programId);
    entries.set(programId, { workspace, name, status, source });
  };
  for (const [id, selection] of represented) {
    const program = programs.get(id);
    if (!program) fail();
    // Terminal selections can have recorded history but no remaining sealed
    // executions. Keep their cards without fabricating a published workspace.
    if (!selection.plan.items.length) continue;
    const ws = require("./program-model-v2-published-workspace.cjs").fromVerifiedSelection(
      db,
      id,
      owner,
      selection,
    );
    const name = range.native.programNames.get(id);
    add(id, ws, name, "native", true);
  }
  for (const entry of migrated) {
    if (represented.has(entry.programId)) fail();
    add(entry.programId, entry.workspace, entry.name, "migrated", entry.active);
  }

  const occupied = new Set(
    range.sessions
      .filter((session) => session.status !== "rest")
      .map((session) => session.scheduledDate),
  );
  // Retained non-rest migration identities must also suppress rest-only labels.
  for (const entry of migrated) for (const date of entry.occupiedDates) occupied.add(date);

  const cycles = [];
  const rest = [];
  const resolveRecovery = require("./program-model-v2-recovery-snapshot.cjs").resolver(db, owner);
  const byProgramDay = new Map();
  for (const [programId, entry] of entries) {
    const { workspace, name, status, source } = entry;
    const trackDefinitions = new Map(
      (workspace.planning?.trainingTracks ?? []).map((track) => [track.key, track]),
    );
    // Audit/read the full workspace above; only serialize visible cycle days.
    for (const [index, cycle] of workspace.cycles.entries()) {
      if (cycle.startLocalDate > end || cycle.endLocalDate < start) continue;
      const days = cycle.days.flatMap((day, index) => {
        if (day.date < start || day.date > end) return [];
        const recovery = resolveRecovery({
          ...day,
          programId,
          cycleKey: cycle.key,
          day: index + 1,
          timezone: workspace.anchor.timezone,
        });
        if (recovery?.snapshot && recoverySnapshots) {
          if (recoverySnapshots.has(recovery.snapshot.occurrenceKey)) fail();
          recoverySnapshots.set(recovery.snapshot.occurrenceKey, recovery.snapshot);
        }
        return [
          {
            date: day.date,
            day: index + 1,
            kind: day.kind,
            protectedRest: day.protectedRest,
            ...(recovery ? { recovery: recovery.summary } : {}),
          },
        ];
      });
      const display = {
        programId,
        programName: name,
        programStatus: status,
        source,
        timezone: workspace.anchor.timezone,
        cycleKey: cycle.key,
        cycleName: cycle.cycleName,
        phaseKey: cycle.phaseKey ?? null,
        phaseName: cycle.phaseName ?? null,
        cycleIndex: index + 1,
        dayCount: cycle.days.length,
        startDate: cycle.startLocalDate,
        endDate: cycle.endLocalDate,
        days,
      };
      cycles.push(display);
      const assignments = new Map();
      for (const assignment of cycle.assignments) {
        if (assignment.date < start || assignment.date > end) continue;
        const tracks = assignments.get(assignment.executionId) ?? new Map();
        const definition = trackDefinitions.get(assignment.trainingTrackKey);
        const key = definition?.key ?? assignment.trackKey;
        tracks.set(key, {
          key,
          name: definition?.name ?? assignment.trackName,
          color: definition?.color ?? null,
        });
        assignments.set(assignment.executionId, tracks);
      }
      let today;
      for (const day of days) {
        const key = programId + ":" + day.date;
        if (byProgramDay.has(key)) fail();
        byProgramDay.set(key, { cycle, assignments });
        if (day.kind !== "rest" || occupied.has(day.date)) continue;
        if (!activeIds.has(programId)) {
          // A completed program provides historical context only.
          today ??= require("./program-model-v2-successor-revision.cjs").todayFor(
            workspace.anchor.timezone,
          );
          if (day.date > today) continue;
        }
        rest.push({
          programId,
          cycleKey: cycle.key,
          cycleName: cycle.cycleName,
          date: day.date,
          day: day.day,
          dayCount: cycle.days.length,
          protectedRest: day.protectedRest,
          recovery: day.recovery,
        });
      }
    }
  }

  const cards = range.sessions.map((session) => {
    const match = byProgramDay.get(session.programId + ":" + session.scheduledDate);
    const executionId = session.id.startsWith("v2-runtime:")
      ? session.id.slice("v2-runtime:".length)
      : null;
    const tracks = match?.assignments.get(executionId);
    return card(
      session,
      match ? { cycle: match.cycle, tracks: tracks ? [...tracks.values()] : [] } : null,
    );
  });
  cards.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || rank(a) - rank(b));
  const counts = new Map();
  for (const day of rest) counts.set(day.date, (counts.get(day.date) ?? 0) + 1);
  const schedules = db.findRecordsByFilter(
    "paideuo_program_schedules",
    "program.owner = {:owner} && status = 'active'",
    "id",
    0,
    0,
    { owner },
  );
  const unactivated =
    !activeIds.size &&
    !schedules.length &&
    [...programs.values()].some(
      (program) =>
        program.getString("status") === "draft" &&
        !represented.has(program.id) &&
        require("./program-model-v2-native-create.cjs").isNativeCreated(db, program.id, owner),
    );
  return {
    sessions: cards,
    cycles,
    // Ambiguous overlapping cycles still appear above, but cannot imply a
    // single rest-day label for the athlete.
    restDays: rest
      .filter((day) => counts.get(day.date) === 1)
      .sort((a, b) => a.date.localeCompare(b.date)),
    unactivated,
  };
};

const overview = (app, owner, { start, end }) => {
  if (!calendar.validRange(start, end))
    throw new BadRequestError("Choose a valid calendar range of up to 42 days.");
  const params = { owner, start, end };
  let result;
  app.runInTransaction((db) => {
    const range = calendar.read(db, params, true);
    const migrated = range.migrated.planning();
    result = {
      start,
      end,
      ...context(db, params, range, migrated),
      trainingWeeks: calendar.trainingWeeks(db, params, migrated),
      summary: calendar.summary(range),
    };
  });
  return result;
};

// The caller supplies the card's civil date. A move/delete cannot silently
// return a stale prescription; the client must refresh the overview.
const detail = (app, owner, { id, date }) => {
  if (typeof id !== "string" || !id || !calendar.validRange(date, date))
    throw new BadRequestError("Provide a workout id and valid scheduled date.");
  let session;
  app.runInTransaction((db) => {
    session = calendar
      .read(db, { owner, start: date, end: date })
      .sessions.find((row) => row.id === id);
    if (!session) throw new ApiError(404, "Workout not found on the requested date.");
  });
  return session;
};
// The overview reference is not authority. Re-read the exact occurrence in
// one verified transaction, requiring the observed snapshot hash.
const recoverySnapshot = (db, owner, { occurrenceKey, date, snapshotHash }) => {
  const digest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  if (!digest(occurrenceKey) || !digest(snapshotHash) || !calendar.validRange(date, date))
    throw new BadRequestError("Provide a recovery occurrence, date and snapshot hash.");
  const params = { owner, start: date, end: date };
  const range = calendar.read(db, params, true);
  const snapshots = new Map();
  context(db, params, range, range.migrated.planning(), snapshots);
  const snapshot = snapshots.get(occurrenceKey);
  if (!snapshot) throw new ApiError(404, "Recovery occurrence not found on the requested date.");
  if (snapshot.snapshotHash !== snapshotHash)
    throw new ApiError(409, "Recovery prescription changed; refresh the schedule.");
  return snapshot;
};
const recoveryDetail = (app, owner, args) => {
  let snapshot;
  app.runInTransaction((db) => {
    snapshot = recoverySnapshot(db, owner, args);
  });
  return snapshot;
};
module.exports = { overview, detail, recoveryDetail, recoverySnapshot, card, context };
