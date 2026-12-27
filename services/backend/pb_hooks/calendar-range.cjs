/* oxlint-disable import/no-commonjs */
// Shared canonical dated read. Both the detailed calendar and compact overview
// must project the exact same identities and audit the full V2 partitions.
// The caller owns the transaction; none of these selections may be cached.
const validRange = (start, end) => {
  const dates = require(__hooks + "/calendar-dates.js");
  const first = dates.parse(start);
  const last = dates.parse(end);
  return !!first && !!last && last >= first && last - first <= 41 * 86400000;
};

const read = (tx, params, retainSelections = false) => {
  const { start, end } = params;
  const {
    completionCollection,
    completionData,
    componentResultCollection,
    ownerFilter,
    state,
    statusFor,
    calendarTodayIn,
  } = require(__hooks + "/calendar-sessions.js");
  const range = "deleted = false && scheduled_date >= {:start} && scheduled_date <= {:end}";
  const rows = tx.findRecordsByFilter(
    "paideuo_scheduled_sessions",
    ownerFilter() + " && " + range,
    "scheduled_date,slot_position,schedule,source_prescription_id,id",
    0,
    0,
    params,
  );
  const completions = tx.findRecordsByFilter(
    completionCollection,
    ownerFilter("session.") +
      " && session.scheduled_date >= {:start} && session.scheduled_date <= {:end}",
    "",
    0,
    0,
    params,
  );
  const bySession = new Map(completions.map((record) => [record.getString("session"), record]));
  const lifecycle = require(__hooks + "/component-execution-store.cjs");
  const componentResultRecords = tx.findRecordsByFilter(
    componentResultCollection,
    ownerFilter("session.") +
      " && session.scheduled_date >= {:start} && session.scheduled_date <= {:end}",
    "session,planned_position,id",
    0,
    0,
    params,
  );
  const { resultData } = require(__hooks + "/component-results.js");
  const resultsBySession = new Map();
  for (const record of componentResultRecords) {
    const sessionId = record.getString("session");
    if (!resultsBySession.has(sessionId)) resultsBySession.set(sessionId, []);
    resultsBySession.get(sessionId).push(resultData(record));
  }
  tx.expandRecords(rows, ["schedule.program"], null);
  const now = new DateTime();
  const todayByTimezone = new Map();
  const v2 = require(__hooks + "/program-model-v2-calendar-read.cjs").reader(tx, params.owner);
  const sessions = rows.map((row) => {
    const schedule = row.expandedOne("schedule");
    const program = schedule?.expandedOne("program");
    const timezone = (schedule ?? row).getString("timezone");
    if (!todayByTimezone.has(timezone)) {
      todayByTimezone.set(timezone, calendarTodayIn(timezone, now));
    }
    return v2.project(row, {
      id: row.id,
      programId: program?.id ?? null,
      programName: program?.getString("name") ?? null,
      timezone,
      scheduledDate: row.getString("scheduled_date"),
      originalDate: row.getString("original_date"),
      manuallyMoved: row.getBool("manually_moved"),
      ...state(
        row,
        completionData(bySession.get(row.id)),
        statusFor(row, todayByTimezone.get(timezone)),
        resultsBySession.get(row.id) ?? [],
        lifecycle.read(bySession.get(row.id)),
      ),
      prescription: JSON.parse(row.getString("prescription_snapshot")),
    });
  });
  const native = require(__hooks + "/program-model-v2-native-calendar.cjs");
  const nativeRead = retainSelections
    ? native.inspect(tx, { owner: params.owner, start, end })
    : { sessions: native.read(tx, { owner: params.owner, start, end }) };
  for (const session of nativeRead.sessions) {
    if (!todayByTimezone.has(session.timezone))
      todayByTimezone.set(session.timezone, calendarTodayIn(session.timezone, now));
    sessions.push(native.enrich(session));
  }
  if (new Set(sessions.map((session) => session.id)).size !== sessions.length)
    throw new ApiError(409, "Calendar execution identities require reconciliation.");
  sessions.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
  return { sessions, todayByTimezone, migrated: v2, native: nativeRead };
};

const summary = ({ sessions, todayByTimezone }) =>
  require(__hooks + "/compliance.js").calculate(
    sessions.map((session) => ({
      today: todayByTimezone.get(session.timezone),
      status: session.status,
      scheduledDate: session.scheduledDate,
      planned: session.prescription.plannedDurationMin ?? null,
      plannedIntensity: session.prescription.plannedIntensity ?? null,
      actual: session.completion?.actualDurationMin ?? null,
      prescription: session.prescription,
      componentResults: session.componentResults,
    })),
  );

const trainingWeeks = (db, params, planning) =>
  require(__hooks + "/calendar-sessions.js").trainingWeeks(
    db,
    params,
    require(__hooks + "/calendar-dates.js"),
    planning,
  );

module.exports = { validRange, read, summary, trainingWeeks };
