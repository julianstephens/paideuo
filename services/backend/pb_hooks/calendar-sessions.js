const completionCollection = "paideuo_session_completions";
const componentResultCollection = "paideuo_workout_component_results";

const ownerFilter = (prefix = "") =>
  `((${prefix}schedule = '' && ${prefix}owner = {:owner}) || ${prefix}schedule.program.owner = {:owner})`;

const sessionSchedule = (db, row) => {
  const schedule = row.getString("schedule");
  return schedule ? db.findRecordById("paideuo_program_schedules", schedule) : row;
};

const ownSession = (db, id, owner) => {
  const [row] = db.findRecordsByFilter(
    "paideuo_scheduled_sessions",
    "id = {:id} && deleted = false && " + ownerFilter(),
    "",
    1,
    0,
    { id, owner },
  );
  if (!row) throw new NotFoundError("Scheduled session not found.");
  return row;
};

const completionData = (record) => {
  if (!record) return null;
  const aerobicMeasurements = JSON.parse(record.getString("aerobic_measurements") || "[]") ?? [];
  const unavailableMeasurements =
    JSON.parse(record.getString("unavailable_measurements") || "[]") ?? [];
  const timing = JSON.parse(record.getString("timing") || "null");
  const { timingData } = require(__hooks + "/workout-timing.cjs");
  return {
    completedDate: record.getString("completed_date"),
    actualDurationMin: JSON.parse(record.getString("actual_duration_min") || "null"),
    sessionRpe: JSON.parse(record.getString("session_rpe") || "null"),
    notes: record.getString("notes"),
    ...(unavailableMeasurements.length ? { unavailableMeasurements } : {}),
    ...(timing ? { timing: timingData(timing) } : {}),
    ...(aerobicMeasurements.length ? { aerobicMeasurements } : {}),
  };
};

const todayIn = (timezone, now = new DateTime()) =>
  now.time().in(new Timezone(timezone)).format("2006-01-02");

const calendarTodayIn = (timezone, now = new DateTime()) => {
  const location = new Timezone(timezone);
  // PocketBase silently uses UTC when the configured timezone cannot be loaded.
  return location.string() === timezone ? now.time().in(location).format("2006-01-02") : null;
};

// Execution state is independent of the clock. Keep the optional caller argument
// implicit: dates are used for compliance and validation, not execution state.
const statusFor = (row) => {
  const prescription = JSON.parse(row.getString("prescription_snapshot") || "{}");
  const { isRestPrescription } = require(__hooks + "/training-prescription.cjs");
  if (isRestPrescription(prescription)) return "rest";
  return row.getString("status");
};

const state = (
  row,
  completion,
  status = row.getString("status"),
  componentResults = [],
  componentExecutions,
) => {
  const prescription = JSON.parse(row.getString("prescription_snapshot") || "{}");
  if (
    componentExecutions !== undefined &&
    (status !== "completed" ||
      !completion ||
      !require(__hooks + "/component-execution.cjs").validProjection(
        componentExecutions,
        prescription,
      ))
  )
    throw new ApiError(409, "Saved component execution evidence requires reconciliation.");
  return {
    sessionLoad: require(__hooks + "/training-load.js").sessionLoad(completion, prescription),
    status,
    completion,
    componentResults,
    ...(componentExecutions?.length ? { componentExecutions } : {}),
    measurementCompleteness: require(
      __hooks + "/measurement-completeness.cjs",
    ).evaluateCompleteness({
      prescription,
      status,
      completion,
      componentResults,
    }),
    revision: $security.sha256(
      JSON.stringify([
        row.getString("scheduled_date"),
        row.getBool("manually_moved"),
        row.getBool("manually_edited"),
        status,
        row.getString("prescription_snapshot"),
        completion?.aerobicMeasurements || completion?.unavailableMeasurements
          ? {
              ...completion,
              ...(completion.aerobicMeasurements
                ? {
                    aerobicMeasurements: require(__hooks + "/schedule-revisions.js").serialize(
                      completion.aerobicMeasurements,
                    ),
                  }
                : {}),
              ...(completion.unavailableMeasurements
                ? {
                    unavailableMeasurements: require(__hooks + "/schedule-revisions.js").serialize(
                      completion.unavailableMeasurements,
                    ),
                  }
                : {}),
            }
          : completion,
        componentResults.some(({ strengthSets }) => strengthSets?.length)
          ? require(__hooks + "/schedule-revisions.js").serialize(componentResults)
          : componentResults,
        ...(componentExecutions?.length
          ? [require(__hooks + "/schedule-revisions.js").serialize(componentExecutions)]
          : []),
      ]),
    ),
  };
};

const weekMs = 7 * 86_400_000;

const trainingWeeks = (db, { owner, start, end }, dates, planning) => {
  const first = dates.parse(start).getTime();
  const last = dates.parse(end).getTime();
  const schedules = db.findRecordsByFilter(
    "paideuo_program_schedules",
    "program.owner = {:owner} && program.status = 'active' && status = 'active' && start_date <= {:end}",
    "start_date,id",
    0,
    0,
    { owner, end },
  );
  db.expandRecords(schedules, ["program"], null);
  const entries =
    planning ?? require("./program-model-v2-calendar-read.cjs").reader(db, owner).planning();
  const workspaces = new Map(entries.map((entry) => [entry.programId, entry]));
  return schedules.flatMap((schedule) => {
    const program = schedule.expandedOne("program");
    const entry = workspaces.get(program.id);
    if (entry) {
      // The existing calendar summary contract uses week labels; migrated
      // microcycles are original legacy weeks, but their dates come from V2.
      const phases = new Map();
      for (const cycle of entry.workspace.cycles) {
        const key = cycle.phaseKey ?? cycle.key;
        if (!phases.has(key)) phases.set(key, []);
        phases.get(key).push(cycle);
      }
      return [...phases.values()].flatMap((cycles) =>
        cycles
          .map((cycle, index) => ({
            cycle,
            context: {
              programId: program.id,
              programName: entry.name,
              blockName: cycle.phaseName || cycle.cycleName,
              week: index + 1,
              durationWeeks: cycles.length,
              startDate: cycle.startLocalDate,
            },
          }))
          .filter(({ cycle }) => cycle.startLocalDate <= end && cycle.endLocalDate >= start)
          .map(({ context }) => context),
      );
    }
    const blocks = db.findRecordsByFilter(
      "paideuo_blocks",
      "program = {:program}",
      "position,id",
      0,
      0,
      { program: program.id },
    );
    let blockStart = dates.parse(schedule.getString("start_date")).getTime();
    const weeks = [];
    for (const block of blocks) {
      if (blockStart > last) break;
      const durationWeeks = block.getInt("duration_weeks");
      const firstIndex = Math.max(0, Math.floor((first - blockStart) / weekMs));
      const lastIndex = Math.min(durationWeeks - 1, Math.floor((last - blockStart) / weekMs));
      for (let index = firstIndex; index <= lastIndex; index++) {
        weeks.push({
          programId: program.id,
          programName: require(__hooks + "/program-model-v2-lifecycle.cjs").metadata(db, program)
            .name,
          blockName: block.getString("name"),
          week: index + 1,
          durationWeeks,
          startDate: dates.format(new Date(blockStart + index * weekMs)),
        });
      }
      blockStart += durationWeeks * weekMs;
    }
    return weeks;
  });
};

// oxlint-disable-next-line import/no-commonjs
module.exports = {
  completionCollection,
  componentResultCollection,
  completionData,
  ownerFilter,
  ownSession,
  sessionSchedule,
  state,
  statusFor,
  trainingWeeks,
  todayIn,
  calendarTodayIn,
};
