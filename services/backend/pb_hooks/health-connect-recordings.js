/* oxlint-disable import/no-commonjs */
// Separate from Google Health's exercise/connection store: never overwrite cloud recordings.
const collection = "paideuo_health_connect_recordings";
const { ownSession } = require("./calendar-sessions.js");
const { hash } = require("./google-health-ingestion.js");
const { serialize } = require("./google-health-recordings.js");

const find = (db, owner, session) =>
  db.findRecordsByFilter(collection, "owner = {:owner} && session = {:session}", "", 1, 0, {
    owner,
    session,
  })[0];
const read = (db, owner, session) => {
  const record = find(db, owner, session);
  return record ? JSON.parse(record.getString("recording")) : null;
};
const error = (message) => {
  throw new BadRequestError(message);
};
const inputWindow = (db, owner, id) => {
  ownSession(db, id, owner);
  return require("./google-health-workout-check.js").workoutWindow(db, id, owner);
};
const windowStatus = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const { startedAt, stoppedAt } = inputWindow(
    event.app,
    event.auth.id,
    event.request.pathValue("id"),
  );
  return event.json(200, { startedAt, stoppedAt });
};
const normalize = (body, window) => {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((k) => !["startedAt", "stoppedAt", "sources"].includes(k)) ||
    body.startedAt !== window.startedAt ||
    body.stoppedAt !== window.stoppedAt ||
    !Array.isArray(body.sources) ||
    body.sources.length < 1 ||
    body.sources.length > 16
  )
    error("Use the current workout window and one to sixteen sources.");

  const seenOrigins = new Set();
  const series = [];
  let total = 0,
    first = null,
    last = null;
  for (const entry of body.sources) {
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      Object.keys(entry).some((k) => !["packageName", "samples"].includes(k)) ||
      typeof entry.packageName !== "string" ||
      !/^[a-zA-Z0-9_.]{1,200}$/.test(entry.packageName) ||
      seenOrigins.has(entry.packageName) ||
      !Array.isArray(entry.samples) ||
      entry.samples.length > 15000
    )
      error("Enter a valid Health Connect source.");
    seenOrigins.add(entry.packageName);
    const samples = [];
    const unique = new Set();
    for (const item of entry.samples) {
      if (
        !Array.isArray(item) ||
        item.length !== 2 ||
        !Number.isSafeInteger(item[0]) ||
        item[0] < window.startedAt ||
        item[0] >= window.stoppedAt ||
        !Number.isInteger(item[1]) ||
        item[1] < 1 ||
        item[1] > 300
      )
        error("Heart-rate samples must be inside the workout window.");
      const key = item.join(":");
      if (unique.has(key)) continue;
      unique.add(key);
      samples.push(item);
    }
    samples.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (!samples.length) continue;
    total += samples.length;
    if (total > 15000) error("The recording contains too many heart-rate samples.");
    const start = samples[0][0],
      end = samples[samples.length - 1][0];
    first = Math.min(first ?? start, start);
    last = Math.max(last ?? end, end);
    const sum = samples.reduce((acc, [, bpm]) => acc + bpm, 0);
    series.push({
      source: {
        id: entry.packageName,
        platform: "HEALTH_CONNECT",
        app: entry.packageName,
        device: "",
      },
      sampleCount: samples.length,
      firstSampleAt: start,
      lastSampleAt: end,
      averageBpm: sum / samples.length,
      maxBpm: Math.max(...samples.map((s) => s[1])),
      samples,
    });
  }
  if (!total) error("No samples are available in this workout window.");
  return {
    provider: "health-connect",
    startedAt: window.startedAt,
    stoppedAt: window.stoppedAt,
    syncedAt: Date.now(),
    sampleCount: total,
    firstSampleAt: first,
    lastSampleAt: last,
    sources: [...seenOrigins].sort(),
    series,
  };
};
const upload = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const owner = event.auth.id,
    session = event.request.pathValue("id");
  const body = event.requestInfo().body;
  let output;
  event.app.runInTransaction((tx) => {
    const window = inputWindow(tx, owner, session);
    const recording = normalize(body, window);
    const digest = hash([
      recording.startedAt,
      recording.stoppedAt,
      recording.series.map((s) => [s.source.id, s.samples]),
    ]);
    const previous = find(tx, owner, session);
    if (previous && previous.getString("content_hash") === digest) {
      output = { status: "unchanged", recording: JSON.parse(previous.getString("recording")) };
      return;
    }
    if (previous) {
      const old = JSON.parse(previous.getString("recording"));
      if (old.startedAt === recording.startedAt && old.stoppedAt === recording.stoppedAt) {
        const expected = new Set(
          old.series.flatMap((s) =>
            s.samples.map(([time, bpm]) => [s.source.app, time, bpm].join(":")),
          ),
        );
        const supplied = new Set(
          recording.series.flatMap((s) =>
            s.samples.map(([time, bpm]) => [s.source.app, time, bpm].join(":")),
          ),
        );
        if ([...expected].some((value) => !supplied.has(value))) {
          throw new ApiError(
            409,
            "The saved recording includes samples absent from this import. It was preserved.",
          );
        }
      }
    }
    const json = serialize(recording);
    if (!json) throw new ApiError(413, "The recording exceeds the storage limit.");
    const record = previous ?? new Record(tx.findCollectionByNameOrId(collection));
    record.set("owner", owner);
    record.set("session", session);
    record.set("recording", json);
    record.set("content_hash", digest);
    tx.save(record);
    output = { status: previous ? "updated" : "created", recording };
  });
  const { series, ...metadata } = output.recording;
  return event.json(200, {
    status: output.status,
    recording: {
      ...metadata,
      stale: false,
      series: series.map(({ samples: _samples, ...info }) => info),
    },
  });
};
const remove = (db, owner, session) => {
  const record = find(db, owner, session);
  if (record) db.delete(record);
};
module.exports = { read, remove, windowStatus, upload, normalize };
