/* oxlint-disable import/no-commonjs */
const collection = "paideuo_google_health_recordings";
const maxRecordingBytes = 4194304;

const find = (db, owner, session) =>
  db.findRecordsByFilter(collection, "owner = {:owner} && session = {:session}", "", 1, 0, {
    owner,
    session,
  })[0];

const read = (db, owner, session) =>
  JSON.parse(find(db, owner, session)?.getString("recording") || "null");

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

const save = (db, owner, session, json) => {
  const record = find(db, owner, session) ?? new Record(db.findCollectionByNameOrId(collection));
  record.set("owner", owner);
  record.set("session", session);
  record.set("recording", json);
  db.save(record);
};

const remove = (db, owner, session) => {
  const record = find(db, owner, session);
  if (record) db.delete(record);
};

module.exports = { read, metadata, serialize, save, remove };
