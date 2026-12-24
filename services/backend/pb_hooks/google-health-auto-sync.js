/* oxlint-disable import/no-commonjs */
const { configuration, forOwner } = require("./google-health.js");

const checks = "paideuo_google_health_workout_checks";
const minute = 60000;
const retryOffsets = [2, 6, 14, 30, 60];
const retryable = ["empty", "request_failed", "incomplete"];
const cursorKey = "paideuo:google-health:auto-sync:cursor";
const batchSize = 8;

const preferences = (connection) =>
  JSON.parse(connection?.getString("auto_sync") || "null") ?? { enabled: false, delayMinutes: 5 };

const findCheck = (db, connection, session) =>
  db.findRecordsByFilter(checks, "connection = {:connection} && session = {:session}", "", 1, 0, {
    connection,
    session,
  })[0];

const setNext = (record, next) => {
  record.set("auto_next_at", next);
  if (!next) {
    record.set("auto_start_at", 0);
    record.set("auto_link_revision", "");
  }
};

const updatePreferences = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const { enabled, delayMinutes } = event.requestInfo().body;
  if (
    typeof enabled !== "boolean" ||
    !Number.isSafeInteger(delayMinutes) ||
    delayMinutes < 0 ||
    delayMinutes > Math.floor((8640000000000000 - Date.now()) / minute) - 61
  ) {
    throw new BadRequestError("Enter an initial delay in whole minutes, zero or greater.");
  }
  const settings = { enabled, delayMinutes };
  event.app.runInTransaction((tx) => {
    const connection = forOwner(tx, event.auth.id);
    if (!connection?.getString("encrypted_refresh_token")) {
      throw new BadRequestError("Connect Google Health before changing automatic sync.");
    }
    connection.set("auto_sync", settings);
    tx.save(connection);
    if (!enabled) {
      const pending = tx.findRecordsByFilter(
        checks,
        "connection = {:connection} && auto_next_at > 0 && auto_link_revision = ''",
        "",
        0,
        0,
        { connection: connection.id },
      );
      for (const job of pending) {
        setNext(job, 0);
        tx.save(job);
      }
    }
  });
  return event.json(200, settings);
};

const schedule = (
  db,
  owner,
  session,
  timing,
  { linkRevision = "", preservePending = false } = {},
) => {
  if (
    !timing ||
    timing.stoppedAt <= timing.startedAt ||
    timing.stoppedAt - timing.startedAt > 6 * 60 * minute
  )
    return;
  if (!configuration()) return;
  const connection = forOwner(db, owner);
  if (!connection?.getString("encrypted_refresh_token")) return;
  const settings = preferences(connection);
  if (!linkRevision && !settings.enabled) return;

  const record =
    findCheck(db, connection.id, session) ?? new Record(db.findCollectionByNameOrId(checks));
  if (preservePending && record.getInt("auto_next_at") && !record.getString("auto_link_revision")) {
    return;
  }
  const first =
    Math.ceil((Date.now() + (linkRevision ? 0 : settings.delayMinutes) * minute) / minute) * minute;
  record.set("connection", connection.id);
  record.set("session", session);
  record.set("auto_start_at", first);
  record.set("auto_link_revision", linkRevision);
  setNext(record, first);
  db.save(record);
};

const cancelLinked = (db, owner, session) => {
  const connection = forOwner(db, owner);
  const job = connection && findCheck(db, connection.id, session);
  if (job?.getString("auto_link_revision")) {
    setNext(job, 0);
    db.save(job);
  }
};

const nextRetry = (record, outcome, now) => {
  if (!retryable.includes(outcome)) return 0;
  const start = record.getInt("auto_start_at");
  return retryOffsets.map((offset) => start + offset * minute).find((time) => time > now) ?? 0;
};

const expired = (record, now) => now >= record.getInt("auto_start_at") + 61 * minute;

const runDue = (db) => {
  if (!configuration()) return;
  const { syncWorkout } = require("./google-health-workout-check.js");
  const store = db.store();
  const now = Date.now();
  const findDue = (cursor) =>
    db.findRecordsByFilter(
      checks,
      "auto_next_at > 0 && auto_next_at <= {:now}" +
        (cursor ? " && (auto_next_at > {:at} || (auto_next_at = {:at} && id > {:id}))" : ""),
      "auto_next_at,id",
      batchSize,
      0,
      cursor ? { now, at: cursor.at, id: cursor.id } : { now },
    );
  const cursor = JSON.parse(store.get(cursorKey) ?? "null");
  let due = findDue(cursor);
  if (cursor && !due.length) {
    store.remove(cursorKey);
    due = findDue(null);
  }
  const deadline = now + 30000;
  for (const job of due) {
    if (Date.now() >= deadline) return;
    // Advance even if a legacy job is read-only and its retry time cannot be updated.
    store.set(cursorKey, JSON.stringify({ at: job.getInt("auto_next_at"), id: job.id }));
    let stage = "load_connection";
    try {
      const connection = db.findRecordById(
        "paideuo_google_health_connections",
        job.getString("connection"),
      );
      stage = "claim";
      syncWorkout(db, connection.getString("owner"), job.getString("session"), job.id, () => {
        stage = "commit";
      });
    } catch {
      db.logger().error(
        "Unable to process a Google Health automatic sync job",
        "jobId",
        job.id,
        "stage",
        stage,
      );
    }
  }
  if (due.length < batchSize) store.remove(cursorKey);
};

module.exports = {
  checks,
  preferences,
  findCheck,
  schedule,
  cancelLinked,
  updatePreferences,
  setNext,
  nextRetry,
  expired,
  runDue,
};
