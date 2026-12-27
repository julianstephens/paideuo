/* oxlint-disable import/no-commonjs */
// Native dated executions do not have a V1 schedule. All ordinary dated
// consumers must use this same verified selection/readiness path.
const reader = require("./program-model-v2-native-read.cjs");
const fail = () => {
  throw new ApiError(409, "Native V2 calendar requires reconciliation.");
};
// All selections belong to this transaction only; never cache across requests.
const compareSessions = (a, b) =>
  a.scheduledDate.localeCompare(b.scheduledDate) || a.id.localeCompare(b.id);
const collect = (
  db,
  { owner, programId, start, end, includeSessions = true },
  retainSelections,
) => {
  const tables = [
    "paideuo_v2_native_authority",
    "paideuo_v2_activation_receipts",
    "paideuo_v2_publication_selections",
  ];
  const installed = tables.filter((table) => {
    try {
      db.findCollectionByNameOrId(table);
      return true;
    } catch {
      return false;
    }
  });
  if (!installed.length) return { sessions: [], represented: new Map(), programNames: new Map() }; // Pre-native migration schema.
  if (installed.length !== tables.length) fail();
  const ids = new Set();
  const filter =
    "(owner = {:owner} || program.owner = {:owner})" +
    (programId ? " && program = {:programId}" : "");
  const params = programId ? { owner, programId } : { owner };
  for (const table of tables)
    for (const row of db.findRecordsByFilter(table, filter, "id", 0, 0, params))
      ids.add(row.getString("program"));
  const sessions = [];
  const seen = new Set();
  const represented = new Map();
  for (const id of ids) {
    const programs = db.findRecordsByFilter(
      "paideuo_programs",
      "id = {:programId} && owner = {:owner}",
      "id",
      0,
      0,
      { programId: id, owner },
    );
    if (programs.length !== 1) fail();
    const selection = reader.read(db, id, owner);
    if (!selection) fail();
    const name = require("./program-model-v2-lifecycle.cjs").metadata(db, programs[0]).name || id;
    const projected = reader.ready(selection, name);
    // Valid recorded observations do not become invisible merely because a
    // selected prescription cannot currently be executed. Still require a
    // verified selection and disjoint IDs; never bypass evidence integrity.
    const history = require("./program-model-v2-recorded-workouts.cjs").read(
      db,
      id,
      owner,
      name,
      new Set(selection.plan.items.map((item) => item.executionId)),
    );
    let first;
    for (const session of [...(projected ?? []), ...history]) {
      if (seen.has(session.id)) fail();
      seen.add(session.id);
      if (retainSelections && (!first || compareSessions(session, first) < 0)) first = session;
      if ((start && session.scheduledDate < start) || (end && session.scheduledDate > end))
        continue;
      if (includeSessions) sessions.push(session);
    }
    if (first) represented.set(id, { selection, first, name });
  }
  sessions.sort(compareSessions);
  // Preserve the original order of programs (their first dated execution or
  // observation, including those outside the requested window).
  const ordered = [...represented].sort((a, b) => compareSessions(a[1].first, b[1].first));
  return {
    sessions,
    represented: new Map(ordered.map(([id, entry]) => [id, entry.selection])),
    programNames: new Map(ordered.map(([id, entry]) => [id, entry.name])),
  };
};
const inspect = (db, options) => collect(db, options, true);
const read = (db, options) => collect(db, options, false).sessions;
const enrich = (session) => {
  const { sessionLoad } = require(__hooks + "/training-load.js");
  const { evaluateCompleteness } = require(__hooks + "/measurement-completeness.cjs");
  return {
    ...session,
    sessionLoad: sessionLoad(session.completion, session.prescription),
    measurementCompleteness: evaluateCompleteness(session),
  };
};
const attention = (sessions, todayFor) =>
  sessions.filter((session) => {
    if (session.prescription.optional) return false;
    if (session.status === "planned") {
      const today = todayFor(session.timezone);
      return today && session.scheduledDate < today;
    }
    return (
      session.status === "completed" &&
      (session.prescription.requiredMeasurements?.length ||
        session.prescription.components.some(
          (c) =>
            !c.optional &&
            (c.targets?.requiredMeasurements?.length ||
              c.samplingProtocol?.requiredCueMeasurements?.length),
        ))
    );
  });
module.exports = { read, inspect, enrich, attention };
