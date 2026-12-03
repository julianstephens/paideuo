/* oxlint-disable import/no-commonjs */
const collection = "paideuo_google_health_recordings";
const maxRecordingBytes = 4194304;

const find = (db, owner, session, exerciseId) =>
  db.findRecordsByFilter(
    collection,
    exerciseId
      ? "owner = {:owner} && exercise = {:exerciseId}"
      : "owner = {:owner} && session = {:session}",
    "",
    1,
    0,
    exerciseId ? { owner, exerciseId } : { owner, session },
  )[0];

const read = (db, owner, session, exerciseId) =>
  JSON.parse(find(db, owner, session, exerciseId)?.getString("recording") || "null");

const metadata = (recording, window) => {
  if (!recording) return null;
  const { series, ...summary } = recording;
  return {
    ...summary,
    stale: recording.startedAt !== window?.startedAt || recording.stoppedAt !== window?.stoppedAt,
    series: series.map(({ samples: _samples, ...source }) => source),
  };
};

const serialize = (recording) => {
  const json = JSON.stringify(recording);
  return encodeURIComponent(json).replace(/%[\dA-F]{2}/g, "x").length <= maxRecordingBytes
    ? json
    : null;
};

const fingerprint = ({ startedAt, stoppedAt, exerciseId, series }) =>
  require("./google-health-ingestion.js").hash([
    startedAt,
    stoppedAt,
    series.map(({ source, samples }) => [
      [source.id ?? "", source.platform ?? "", source.app ?? "", source.device ?? ""],
      samples,
    ]),
    ...(exerciseId ? [exerciseId] : []),
  ]);

const save = (db, owner, session, recording, json) => {
  const existing = find(db, owner, session, recording.exerciseId);
  const contentHash = fingerprint(recording);
  const storedHash = existing?.getString("content_hash");
  const prior = existing && !storedHash ? JSON.parse(existing.getString("recording")) : null;
  if (existing && (storedHash || fingerprint(prior)) === contentHash) {
    if (!storedHash) {
      existing.set("content_hash", contentHash);
      db.save(existing);
    }
    return {
      recording: prior ?? JSON.parse(existing.getString("recording")),
      contentHash,
      status: "unchanged",
    };
  }
  const record = existing ?? new Record(db.findCollectionByNameOrId(collection));
  record.set("owner", owner);
  record.set("session", recording.exerciseId ? "" : session);
  record.set("exercise", recording.exerciseId ?? "");
  record.set("recording", json);
  record.set("content_hash", contentHash);
  db.save(record);
  return { recording, contentHash, status: existing ? "updated" : "created" };
};

const remove = (db, owner, session, exerciseId) => {
  const record = find(db, owner, session, exerciseId);
  if (record) db.delete(record);
};

module.exports = { read, metadata, serialize, save, remove };
