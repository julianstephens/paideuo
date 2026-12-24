/* oxlint-disable import/no-commonjs */
// Native dated executions do not have a V1 schedule. All ordinary dated
// consumers must use this same verified selection/readiness path.
const reader = require("./program-model-v2-native-read.cjs");
const fail = () => {
  throw new ApiError(409, "Native V2 calendar requires reconciliation.");
};
const read = (db, { owner, programId, start, end }) => {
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
  if (!installed.length) return []; // Pre-native migration schema.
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
    const projected = reader.ready(
      selection,
      require("./program-model-v2-lifecycle.cjs").metadata(db, programs[0]).name || id,
    );
    // Valid recorded observations do not become invisible merely because a
    // selected prescription cannot currently be executed. Still require a
    // verified selection and disjoint IDs; never bypass evidence integrity.
    const history = require("./program-model-v2-recorded-workouts.cjs").read(
      db,
      id,
      owner,
      require("./program-model-v2-lifecycle.cjs").metadata(db, programs[0]).name || id,
      new Set(selection.plan.items.map((item) => item.executionId)),
    );
    for (const session of [...(projected ?? []), ...history]) {
      if (seen.has(session.id)) fail();
      seen.add(session.id);
      if ((start && session.scheduledDate < start) || (end && session.scheduledDate > end))
        continue;
      sessions.push(session);
    }
  }
  return sessions.sort(
    (a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id.localeCompare(b.id),
  );
};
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
module.exports = { read, enrich, attention };
