/* oxlint-disable import/no-commonjs */
const { configuration, forOwner } = require("./google-health.js");
const { ownSession, completionCollection } = require("./calendar-sessions.js");
const { fetchRecording } = require("./google-health-heart-rate.js");

const recordings = require("./google-health-recordings.js");

const checks = "paideuo_google_health_workout_checks";
const maximumDuration = 6 * 60 * 60 * 1000;

const workoutWindow = (db, id, owner, required = true) => {
  const session = ownSession(db, id, owner);
  const [completion] = db.findRecordsByFilter(completionCollection, "session = {:id}", "", 1, 0, {
    id,
  });
  const { startedAt, stoppedAt } = JSON.parse(completion?.getString("timing") || "null") ?? {};
  if (
    session.getString("status") !== "completed" ||
    !Number.isSafeInteger(startedAt) ||
    !Number.isSafeInteger(stoppedAt) ||
    startedAt <= 0 ||
    stoppedAt > 8640000000000000 ||
    stoppedAt <= startedAt ||
    stoppedAt - startedAt > maximumDuration
  ) {
    if (required)
      throw new BadRequestError("A completed workout with valid saved timing is required.");
    return null;
  }
  return { startedAt, stoppedAt };
};

const findCheck = (db, connection, session) =>
  db.findRecordsByFilter(checks, "connection = {:connection} && session = {:session}", "", 1, 0, {
    connection,
    session,
  })[0];

const summaryFor = (record, window) => {
  const summary = JSON.parse(record?.getString("summary") || "null");
  return summary?.startedAt === window.startedAt && summary?.stoppedAt === window.stoppedAt
    ? summary
    : null;
};

const status = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  const window = workoutWindow(event.app, id, owner, false);
  const connection = forOwner(event.app, owner);
  return event.json(200, {
    available: Boolean(configuration()),
    connected: Boolean(connection?.getString("encrypted_refresh_token")),
    eligible: Boolean(window),
    summary:
      connection && window ? summaryFor(findCheck(event.app, connection.id, id), window) : null,
    recording: recordings.metadata(recordings.read(event.app, owner, id), window),
  });
};

const check = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  const config = configuration();
  const lease = $security.randomString(32);
  const attemptedAt = Date.now();
  let window;
  let ciphertext;
  event.app.runInTransaction((tx) => {
    window = workoutWindow(tx, id, owner);
    const connection = forOwner(tx, owner);
    if (!config || !connection?.getString("encrypted_refresh_token")) {
      throw new BadRequestError("Connect Google Health in Settings before checking heart rate.");
    }
    if (connection.getInt("check_lease_until") > Date.now()) {
      throw new ApiError(409, "A Google Health check is already running. Try again shortly.");
    }
    ciphertext = connection.getString("encrypted_refresh_token");
    connection.set("check_lease", lease);
    connection.set("check_lease_until", Date.now() + 60000);
    tx.save(connection);
  });

  let outcome;
  let coverage;
  let recording;
  let recordingJson;
  try {
    const refreshToken = toString($security.decrypt(ciphertext, config.key));
    const fetched = fetchRecording({
      config,
      refreshToken,
      window,
      send: (options) => $http.send(options),
      wait: (delay) => sleep(delay),
      now: () => Date.now(),
    });
    if (fetched.coverage.sampleCount) {
      recording = {
        provider: "google-health",
        ...window,
        syncedAt: Date.now(),
        ...fetched.coverage,
        series: fetched.series,
      };
      recordingJson = recordings.serialize(recording);
      if (!recordingJson) {
        const error = new Error("Recording exceeds the storage limit.");
        error.outcome = "recording_too_large";
        throw error;
      }
    }
    coverage = fetched.coverage;
    outcome = coverage.sampleCount ? "samples_found" : "empty";
  } catch (error) {
    outcome = error.outcome ?? "request_failed";
  }

  let summary;
  let savedRecording;
  event.app.runInTransaction((tx) => {
    const connection = forOwner(tx, owner);
    if (
      connection?.getString("check_lease") !== lease ||
      connection.getInt("check_lease_until") <= Date.now()
    )
      return;
    connection.set("check_lease", "");
    connection.set("check_lease_until", 0);
    tx.save(connection);
    if (connection.getString("encrypted_refresh_token") !== ciphertext) return;

    let current;
    try {
      current = workoutWindow(tx, id, owner);
    } catch (error) {
      if (error instanceof NotFoundError || error instanceof BadRequestError) return;
      throw error;
    }
    if (current.startedAt !== window.startedAt || current.stoppedAt !== window.stoppedAt) return;
    if (recordingJson) recordings.save(tx, owner, id, recordingJson);
    savedRecording = recordings.metadata(
      recordingJson ? recording : recordings.read(tx, owner, id),
      window,
    );
    const existing = findCheck(tx, connection.id, id);
    const previous = summaryFor(existing, window);
    const record = existing ?? new Record(tx.findCollectionByNameOrId(checks));
    summary = {
      ...window,
      attemptedAt,
      outcome,
      lastSuccess: coverage
        ? { completedAt: Date.now(), ...coverage }
        : (previous?.lastSuccess ?? null),
    };
    record.set("connection", connection.id);
    record.set("session", id);
    record.set("summary", summary);
    tx.save(record);
  });
  if (!summary) throw new ApiError(409, "The workout or connection changed. Reload and try again.");
  return event.json(200, {
    available: true,
    connected: true,
    eligible: true,
    summary,
    recording: savedRecording,
  });
};

const getRecording = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const id = event.request.pathValue("id");
  const owner = event.auth.id;
  const window = workoutWindow(event.app, id, owner, false);
  const recording = recordings.read(event.app, owner, id);
  if (!recording) throw new NotFoundError("No heart-rate recording is saved for this workout.");
  return event.json(200, { ...recording, stale: recordings.metadata(recording, window).stale });
};

const deleteRecording = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const id = event.request.pathValue("id");
  const owner = event.auth.id;
  event.app.runInTransaction((tx) => {
    ownSession(tx, id, owner);
    const connection = forOwner(tx, owner);
    if (connection?.getInt("check_lease_until") > Date.now()) {
      throw new ApiError(409, "A Google Health sync is running. Try again shortly.");
    }
    recordings.remove(tx, owner, id);
  });
  return event.noContent(204);
};

module.exports = { status, check, getRecording, deleteRecording };
