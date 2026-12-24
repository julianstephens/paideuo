/* oxlint-disable import/no-commonjs */
const { configuration, forOwner } = require("./google-health.js");
const { ownSession, completionCollection } = require("./calendar-sessions.js");
const { fetchRecording } = require("./google-health-heart-rate.js");

const recordings = require("./google-health-recordings.js");
const healthConnect = require("./health-connect-recordings.js");
const { select: selectRecording } = require("./health-recording-selection.js");

const ingestion = require("./google-health-ingestion.js");
const autoSync = require("./google-health-auto-sync.js");
const { linkedInterval } = require("./google-health-matching.js");
const { checks, findCheck } = autoSync;
const maximumDuration = 6 * 60 * 60 * 1000;

const workoutWindow = (db, id, owner, required = true) => {
  const session = ownSession(db, id, owner);
  const [completion] = db.findRecordsByFilter(completionCollection, "session = {:id}", "", 1, 0, {
    id,
  });
  const timing = JSON.parse(completion?.getString("timing") || "null");
  const window =
    session.getString("status") === "completed" ? (timing ?? linkedInterval(db, owner, id)) : null;
  const { startedAt, stoppedAt, exerciseId, linkRevision } = window ?? {};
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
      throw new BadRequestError(
        "A completed workout with valid timing or a linked exercise is required.",
      );
    return null;
  }
  return { startedAt, stoppedAt, ...(exerciseId && { exerciseId, linkRevision }) };
};

const summaryFor = (record, window) => {
  const summary = JSON.parse(record?.getString("summary") || "null");
  return summary?.startedAt === window.startedAt &&
    summary?.stoppedAt === window.stoppedAt &&
    summary?.exerciseId === window.exerciseId
    ? summary
    : null;
};

const permittedJob = (job, window, connection) => {
  const linked = job.getString("auto_link_revision");
  return linked
    ? linked === window.linkRevision
    : !window.exerciseId && autoSync.preferences(connection).enabled;
};

const status = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  const window = workoutWindow(event.app, id, owner, false);
  const connection = forOwner(event.app, owner);
  const existing = connection && findCheck(event.app, connection.id, id);
  return event.json(200, {
    available: Boolean(configuration()),
    connected: Boolean(connection?.getString("encrypted_refresh_token")),
    eligible: Boolean(window),
    summary: existing && window ? summaryFor(existing, window) : null,
    nextSyncAt: window ? existing?.getInt("auto_next_at") || null : null,
    recording: (() => {
      const selected = selectRecording(
        healthConnect.read(event.app, owner, id),
        recordings.read(event.app, owner, id, window?.exerciseId),
        window,
      );
      return selected ? recordings.metadata(selected.recording, window) : null;
    })(),
  });
};

const syncWorkout = (db, owner, id, jobId, onCommit) => {
  const config = configuration();
  const attemptedAt = Date.now();
  let window;
  let claim;
  let scheduledAt;
  db.runInTransaction((tx) => {
    const connection = forOwner(tx, owner);
    if (jobId) {
      const job = connection && findCheck(tx, connection.id, id);
      scheduledAt = job?.getInt("auto_next_at");
      if (job?.id !== jobId || !scheduledAt || scheduledAt > Date.now()) return;
      try {
        window = workoutWindow(tx, id, owner, false);
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error;
      }
      if (
        !window ||
        autoSync.expired(job, Date.now()) ||
        !connection.getString("encrypted_refresh_token") ||
        !permittedJob(job, window, connection)
      ) {
        autoSync.setNext(job, 0);
        tx.save(job);
        return;
      }
    } else {
      window = workoutWindow(tx, id, owner);
    }
    if (!config || !connection?.getString("encrypted_refresh_token")) {
      throw new BadRequestError("Connect Google Health in Settings before checking heart rate.");
    }
    claim = ingestion.claim(tx, owner);
    if (!claim && !jobId) {
      throw new ApiError(409, "A Google Health check is already running. Try again shortly.");
    }
  });

  if (!claim) return null;

  let outcome;
  let coverage;
  let recording;
  let recordingJson;
  try {
    const refreshToken = toString($security.decrypt(claim.ciphertext, config.key));
    const fetched = fetchRecording({
      config,
      refreshToken,
      window,
      send: (options) => $http.send(options),
      wait: (delay) => sleep(delay),
      now: () => Date.now(),
      logDiagnostics: (diagnostics) =>
        db
          .logger()
          .info(
            "Google Health heart-rate fetch diagnostics",
            ...Object.entries(diagnostics).flat(),
          ),
    });
    if (fetched.coverage.sampleCount) {
      recording = {
        provider: "google-health",
        startedAt: window.startedAt,
        stoppedAt: window.stoppedAt,
        ...(window.exerciseId && { exerciseId: window.exerciseId }),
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
  let nextSyncAt;
  onCommit?.();
  ingestion.commit(db, owner, claim, (tx) => {
    const connection = forOwner(tx, owner);

    let current;
    try {
      current = workoutWindow(tx, id, owner);
    } catch (error) {
      if (error instanceof NotFoundError || error instanceof BadRequestError) return;
      throw error;
    }
    if (
      current.startedAt !== window.startedAt ||
      current.stoppedAt !== window.stoppedAt ||
      current.linkRevision !== window.linkRevision
    )
      return;
    const existing = findCheck(tx, connection.id, id);
    if (
      jobId &&
      (existing?.id !== jobId ||
        existing.getInt("auto_next_at") !== scheduledAt ||
        !permittedJob(existing, current, connection))
    )
      return;
    const saved = recordingJson && recordings.save(tx, owner, id, recording, recordingJson);
    savedRecording = recordings.metadata(
      saved ? saved.recording : recordings.read(tx, owner, id, window.exerciseId),
      window,
    );
    if (coverage) {
      const counts = { created: 0, updated: 0, unchanged: 0, skipped: 0 };
      if (saved) counts[saved.status]++;
      ingestion.audit(
        tx,
        owner,
        claim,
        "google-health-heart-rate",
        ingestion.hash({
          session: id,
          ...window,
          contentHash: saved ? saved.contentHash : null,
        }),
        counts,
        Boolean(jobId),
      );
    }
    const previous = summaryFor(existing, window);
    const record = existing ?? new Record(tx.findCollectionByNameOrId(checks));
    summary = {
      startedAt: window.startedAt,
      stoppedAt: window.stoppedAt,
      ...(window.exerciseId && { exerciseId: window.exerciseId }),
      attemptedAt,
      outcome,
      lastSuccess: coverage
        ? { completedAt: Date.now(), ...coverage }
        : (previous?.lastSuccess ?? null),
    };
    record.set("connection", connection.id);
    record.set("session", id);
    record.set("summary", summary);
    if (jobId) autoSync.setNext(record, autoSync.nextRetry(record, outcome, Date.now()));
    else if (recordingJson) autoSync.setNext(record, 0);
    nextSyncAt = record.getInt("auto_next_at") || null;
    tx.save(record);
  });
  if (!summary) return null;
  return {
    available: true,
    connected: true,
    eligible: true,
    summary,
    nextSyncAt,
    recording: savedRecording,
  };
};

const check = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const result = syncWorkout(event.app, event.auth.id, event.request.pathValue("id"));
  if (!result) throw new ApiError(409, "The workout or connection changed. Reload and try again.");
  return event.json(200, result);
};

const readWorkoutRecording = (db, owner, id) => {
  if (id.startsWith("v2-runtime:"))
    return require("./program-model-v2-heart-rate.cjs").read(db, owner, id);
  const window = workoutWindow(db, id, owner, false);
  const selected = selectRecording(
    healthConnect.read(db, owner, id),
    recordings.read(db, owner, id, window?.exerciseId),
    window,
  );
  if (!selected) throw new NotFoundError("No heart-rate recording is saved for this workout.");
  return { ...selected.recording, stale: selected.stale };
};

const getRecording = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  let result;
  event.app.runInTransaction((tx) => {
    result = readWorkoutRecording(tx, event.auth.id, event.request.pathValue("id"));
  });
  return event.json(200, result);
};

const deleteRecording = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const id = event.request.pathValue("id");
  const owner = event.auth.id;
  event.app.runInTransaction((tx) => {
    if (id.startsWith("v2-runtime:")) {
      require("./program-model-v2-heart-rate.cjs").remove(tx, owner, id);
      return;
    }
    const window = workoutWindow(tx, id, owner, false);
    const connection = forOwner(tx, owner);
    if (connection?.getInt("check_lease_until") > Date.now()) {
      throw new ApiError(409, "A Google Health sync is running. Try again shortly.");
    }
    recordings.remove(tx, owner, id, window?.exerciseId);
    healthConnect.remove(tx, owner, id);
    const job = connection && findCheck(tx, connection.id, id);
    if (job?.getInt("auto_next_at")) {
      autoSync.setNext(job, 0);
      tx.save(job);
    }
  });
  return event.noContent(204);
};

module.exports = {
  status,
  check,
  getRecording,
  deleteRecording,
  syncWorkout,
  workoutWindow,
  readWorkoutRecording,
};
