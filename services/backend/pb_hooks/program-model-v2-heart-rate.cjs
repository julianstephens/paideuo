/* oxlint-disable import/no-commonjs */
// Health Connect recordings attach only to verified completed execution seals.
// No V1 session is created, no execution result or timing is mutated.
const { completed } = require("./program-model-v2-completed-consumer.cjs");
const { serialize } = require("./program-model-v2-domain.cjs");
const table = "paideuo_v2_health_connect_recordings";
const hash = (x) => $security.sha256(serialize(x));
const identity = (session) => {
  const parts = session.revision?.split(":") || [];
  if (
    parts.length !== 3 ||
    parts[0] !== "v2-runtime" ||
    parts[1] !== session.programId ||
    !/^[a-f0-9]{64}$/.test(parts[2])
  )
    throw new ApiError(409, "Completed workout seal requires reconciliation.");
  return {
    programId: session.programId,
    executionKey: session.id.slice("v2-runtime:".length),
    snapshotHash: parts[2],
  };
};
const windowFor = (session) => {
  const { startedAt, stoppedAt } = session.completion?.timing || {};
  if (
    !Number.isSafeInteger(startedAt) ||
    !Number.isSafeInteger(stoppedAt) ||
    startedAt <= 0 ||
    stoppedAt <= startedAt ||
    stoppedAt - startedAt > 6 * 60 * 60 * 1000
  )
    throw new BadRequestError("A completed workout with valid timing is required.");
  return { startedAt, stoppedAt };
};
const basis = (db, owner, id) => {
  const session = completed(db, owner, id);
  return { ...identity(session), ...windowFor(session) };
};
const find = (db, owner, b) => {
  const rows = db.findRecordsByFilter(
    table,
    "owner = {:owner} && program = {:programId} && execution_key = {:executionKey}",
    "id",
    0,
    0,
    { owner, programId: b.programId, executionKey: b.executionKey },
  );
  if (rows.length > 1 || (rows.length && rows[0].getString("snapshot_hash") !== b.snapshotHash))
    throw new ApiError(409, "Saved heart-rate recording belongs to a different execution seal.");
  return rows[0];
};
const fingerprint = (r) =>
  hash([r.startedAt, r.stoppedAt, r.series.map((s) => [s.source.id, s.samples])]);
const checked = (row, b) => {
  const recording = JSON.parse(row.getString("recording"));
  if (
    recording.startedAt !== b.startedAt ||
    recording.stoppedAt !== b.stoppedAt ||
    fingerprint(recording) !== row.getString("content_hash")
  )
    throw new ApiError(409, "Saved heart-rate recording requires reconciliation.");
  return recording;
};
const windowStatus = (event) => {
  let result;
  event.app.runInTransaction((db) => {
    const { startedAt, stoppedAt } = basis(db, event.auth.id, event.request.pathValue("id"));
    result = { startedAt, stoppedAt };
  });
  return event.json(200, result);
};
const upload = (event) => {
  const owner = event.auth.id,
    id = event.request.pathValue("id");
  let result;
  event.app.runInTransaction((db) => {
    const b = basis(db, owner, id);
    const r = require("./health-connect-recordings.js").normalize(event.requestInfo().body, b);
    const digest = fingerprint(r),
      prior = find(db, owner, b);
    if (prior) {
      const original = checked(prior, b);
      if (digest === prior.getString("content_hash")) {
        result = { status: "unchanged", recording: original };
        return;
      }
      const samples = new Set(
        r.series.flatMap((s) => s.samples.map(([time, bpm]) => [s.source.id, time, bpm].join(":"))),
      );
      if (
        original.series.some((s) =>
          s.samples.some(([time, bpm]) => !samples.has([s.source.id, time, bpm].join(":"))),
        )
      )
        throw new ApiError(
          409,
          "The saved recording includes samples absent from this import. It was preserved.",
        );
    }
    const json = require("./google-health-recordings.js").serialize(r);
    if (!json) throw new ApiError(413, "The recording exceeds the storage limit.");
    const row =
      prior ||
      new Record(db.findCollectionByNameOrId(table), {
        owner,
        program: b.programId,
        execution_key: b.executionKey,
        snapshot_hash: b.snapshotHash,
      });
    row.set("recording", json);
    row.set("content_hash", digest);
    db.save(row);
    result = { status: prior ? "updated" : "created", recording: r };
  });
  const { series, ...metadata } = result.recording;
  return event.json(200, {
    status: result.status,
    recording: {
      ...metadata,
      stale: false,
      series: series.map(({ samples: _samples, ...info }) => info),
    },
  });
};
const read = (db, owner, id) => {
  const session = completed(db, owner, id);
  const imported = require("./program-model-v2-recorded-workouts.cjs").storedRecording(
    db,
    owner,
    session,
  );
  if (session.completion?.timing) {
    const b = { ...identity(session), ...windowFor(session) },
      row = find(db, owner, b);
    if (row) return { ...checked(row, b), stale: false };
  }
  if (imported) return imported;
  throw new NotFoundError("No heart-rate recording is saved for this workout.");
};
const remove = (db, owner, id) => {
  const b = basis(db, owner, id),
    row = find(db, owner, b);
  if (row) db.delete(row);
};
module.exports = { windowFor, identity, windowStatus, upload, read, remove };
