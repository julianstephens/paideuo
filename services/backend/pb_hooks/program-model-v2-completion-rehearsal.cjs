/* oxlint-disable import/no-commonjs */
// A disposable, explicitly scoped rehearsal only. Never accept forwarded IP
// headers, expose this server through a proxy or configure these on production.
const table = "paideuo_v2_rehearsal_results";
const read = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const allowedScope = (remote, programId, owner, env) =>
  /^(127\.0\.0\.1|\[::1\]):[0-9]+$/.test(remote) &&
  !!programId &&
  !!owner &&
  env.program === programId &&
  env.owner === owner;
const requireScope = (event, db, programId, owner) => {
  const env = {
    program:
      typeof $os === "undefined" ? "" : $os.getenv("PAIDEUO_PMV2_COMPLETION_REHEARSAL_PROGRAM"),
    owner: typeof $os === "undefined" ? "" : $os.getenv("PAIDEUO_PMV2_COMPLETION_REHEARSAL_OWNER"),
  };
  if (!allowedScope(event.request.remoteAddr, programId, owner, env))
    throw new ApiError(403, "Completion rehearsal is disabled.");
  if (
    !read(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", { programId, owner })
      .length
  )
    throw new NotFoundError("Program not found.");
  if (require(__hooks + "/program-model-v2-cutover.cjs").marker(db, programId))
    throw new ApiError(403, "Completion rehearsal is disabled for cutover programs.");
  const schedules = read(db, "paideuo_program_schedules", "program = {:programId}", { programId });
  // Exact reviewed publication, legacy history and zero real execution results.
  require(__hooks + "/program-model-v2-migration-observation.cjs").requireMigrationObservation(
    db,
    programId,
    owner,
    schedules,
    "Completion rehearsal requires reviewed candidate.",
  );
  try {
    db.findCollectionByNameOrId(table);
  } catch {
    throw new ApiError(409, "Completion rehearsal storage is unavailable.");
  }
};
const onlyFields = (value, allowed) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every((k) => allowed.includes(k));
const fixtureValid = (input, snapshot) => {
  // Deliberately synthetic evidence, never a real workout result. The normal
  // result protocol still verifies all identities, hashes and timestamps.
  return (
    onlyFields(input, [
      "schemaVersion",
      "kind",
      "programId",
      "executionId",
      "logicalKey",
      "executionRevision",
      "attemptId",
      "operationId",
      "state",
      "snapshotHash",
      "finishedAt",
      "elapsedMs",
      "componentResults",
    ]) &&
    typeof input.attemptId === "string" &&
    /^rehearsal-[a-z0-9-]+$/.test(input.attemptId) &&
    input.operationId === "complete:" + input.attemptId &&
    input.elapsedMs === 0 &&
    Array.isArray(input.componentResults) &&
    input.componentResults.length === snapshot.members.length &&
    input.componentResults.every(
      (c) =>
        onlyFields(c, ["componentKey", "contributionIdentity", "resultHash", "result"]) &&
        onlyFields(c.result, ["rehearsal"]) &&
        c.result.rehearsal === true,
    )
  );
};
const plan = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  let data;
  event.app.runInTransaction((tx) => {
    requireScope(event, tx, programId, owner);
    data = require(__hooks + "/program-model-v2-published-consumer.cjs").inventory(
      tx,
      programId,
      owner,
    );
  });
  return event.json(200, data);
};
module.exports = { table, allowedScope, requireScope, fixtureValid, plan };
