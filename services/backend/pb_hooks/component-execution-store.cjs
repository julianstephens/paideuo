/* oxlint-disable import/no-commonjs */
const { normalizeEntries, normalizeForSnapshot } = require("./component-execution.cjs");
const field = "component_executions";
const read = (record, prescription) => {
  if (!record) return undefined;
  try {
    const raw = JSON.parse(record.getString(field) || "null");
    if (raw === null) return undefined;
    const entries =
      prescription === undefined ? normalizeEntries(raw) : normalizeForSnapshot(raw, prescription);
    return entries.length ? entries : undefined;
  } catch {
    throw new ApiError(409, "Saved component execution evidence requires reconciliation.");
  }
};
const parse = (values, prescription, requireAll = false) => {
  try {
    const entries = normalizeForSnapshot(values, prescription, requireAll);
    return entries.length ? entries : undefined;
  } catch (error) {
    throw new BadRequestError(error.message);
  }
};
const same = (left, right) => JSON.stringify(left ?? []) === JSON.stringify(right ?? []);

// A narrow revision-checked correction for MCP. It never rewrites actuals,
// timing, the completion date, or the original workout prescription.
const correct = (app, owner, { id, revision, componentExecutions }) => {
  if (
    typeof id !== "string" ||
    !id ||
    typeof revision !== "string" ||
    !revision ||
    componentExecutions === undefined
  )
    throw new BadRequestError(
      "Provide a workout id, current revision and component execution outcomes.",
    );
  if (id.startsWith("v2-runtime:"))
    return require("./program-model-v2-component-corrections.cjs").correct(app, owner, {
      id,
      revision,
      componentExecutions,
    });
  const {
    ownSession,
    statusFor,
    state,
    completionCollection,
    componentResultCollection,
    completionData,
  } = require("./calendar-sessions.js");
  const { resultData } = require("./component-results.js");
  let result;
  app.runInTransaction((db) => {
    const row = ownSession(db, id, owner);
    require("./program-model-v2-v1-guard.cjs").guard(db, "paideuo_scheduled_sessions", row);
    const [record] = db.findRecordsByFilter(completionCollection, "session = {:id}", "", 1, 0, {
      id,
    });
    if (!record || statusFor(row) !== "completed")
      throw new BadRequestError(
        "Only completed workouts can have their component outcomes corrected.",
      );
    const actuals = db
      .findRecordsByFilter(
        componentResultCollection,
        "session = {:id}",
        "planned_position,id",
        0,
        0,
        { id },
      )
      .map(resultData);
    const completion = completionData(record);
    const current = state(row, completion, "completed", actuals, read(record));
    const snapshot = JSON.parse(row.getString("prescription_snapshot") || "{}");
    const conflict = () => new ApiError(409, "This session changed. Reload it before saving.");
    let desired;
    try {
      desired = parse(componentExecutions, snapshot);
    } catch (error) {
      if (current.revision !== revision) throw conflict();
      throw error;
    }
    if (same(current.componentExecutions, desired)) {
      result = current;
      return;
    }
    if (current.revision !== revision) throw conflict();
    record.set(field, desired ?? null);
    db.save(record);
    result = state(row, completion, "completed", actuals, desired);
  });
  return result;
};
module.exports = { field, read, parse, same, correct };
