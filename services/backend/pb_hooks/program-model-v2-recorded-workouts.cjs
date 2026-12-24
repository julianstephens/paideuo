/* oxlint-disable import/no-commonjs */
// A recorded workout is an immutable observation, not a fabricated execution
// reservation or device completion attempt. The ordinary review wire format
// is its canonical data; missing timing/measurements stay missing.
const { serialize } = require("./program-model-v2-domain.cjs");
const { validProjection } = require("./program-model-v2-consumer-contract.cjs");
const table = "paideuo_v2_recorded_workouts";
const digest = (value) => $security.sha256(serialize(value));
const fail = () => {
  throw new ApiError(409, "Recorded workout evidence requires reconciliation.");
};
const civil = (v) =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
const validate = (record, id, programId, owner) => {
  if (
    !record ||
    record.id !== id ||
    record.programId !== programId ||
    record.owner !== owner ||
    !civil(record.scheduledDate) ||
    !civil(record.originalDate) ||
    typeof record.timezone !== "string" ||
    !record.timezone ||
    !["completed", "skipped", "deleted"].includes(record.status) ||
    (record.status === "completed") !== !!record.completion ||
    !Array.isArray(record.componentResults) ||
    !validProjection(record)
  )
    fail();
  const keys = new Set(record.prescription.components.map((c) => c.key));
  if (
    record.componentResults.some((r) => !keys.has(r.componentKey)) ||
    new Set(record.componentResults.map((r) => r.componentKey)).size !==
      record.componentResults.length
  )
    fail();
  return record;
};
const read = (db, programId, owner, programName, reservedIds = new Set()) => {
  // Older schema fixtures predate recorded workouts.
  if (typeof db.hasTable === "function" && !db.hasTable(table)) return [];
  if (typeof db.hasTable !== "function") {
    try {
      db.findCollectionByNameOrId(table);
    } catch {
      return [];
    }
  }
  const rows = db.findRecordsByFilter(table, "program = {:programId}", "id", 0, 0, { programId });
  const result = [];
  for (const row of rows) {
    const value = JSON.parse(row.getString("record"));
    if (
      row.getString("owner") !== owner ||
      reservedIds.has(row.id) ||
      digest(value) !== row.getString("record_hash")
    )
      fail();
    validate(value, row.id, programId, owner);
    if (value.status === "deleted") continue;
    const { owner: _owner, evidence: _evidence, id, ...rest } = value;
    result.push({
      ...rest,
      id: "v2-runtime:" + id,
      programName,
      revision: "v2-runtime:" + programId + ":" + row.getString("record_hash"),
    });
  }
  return result;
};
const insert = (db, input) => {
  const record = JSON.parse(JSON.stringify(input));
  validate(record, record.id, record.programId, record.owner);
  const row = new Record(db.findCollectionByNameOrId(table), {
    id: record.id,
    program: record.programId,
    owner: record.owner,
    record,
    record_hash: digest(record),
  });
  db.save(row);
  return row;
};
const storedRecording = (db, owner, session) => {
  if (typeof db.hasTable === "function" && !db.hasTable(table)) return null;
  if (typeof db.hasTable !== "function") {
    try {
      db.findCollectionByNameOrId(table);
    } catch {
      return null;
    }
  }
  const id = session.id.slice("v2-runtime:".length);
  const rows = db.findRecordsByFilter(
    table,
    "id = {:id} && program = {:programId} && owner = {:owner}",
    "id",
    0,
    0,
    { id, programId: session.programId, owner },
  );
  if (!rows.length) return null;
  if (rows.length !== 1) fail();
  const row = rows[0],
    value = JSON.parse(row.getString("record"));
  if (digest(value) !== row.getString("record_hash")) fail();
  validate(value, id, session.programId, owner);
  const e = value.evidence ?? {},
    decode = (r) => (typeof r?.recording === "string" ? JSON.parse(r.recording) : r?.recording);
  const local = decode(e.localRecordings?.[0]);
  const cloud = decode(e.providerRecordings?.[0] ?? e.linkedProviderRecordings?.[0]);
  const selected = require("./health-recording-selection.js").select(
    local,
    cloud,
    session.completion?.timing,
  );
  return selected ? { ...selected.recording, stale: selected.stale } : null;
};
module.exports = { table, validate, digest, read, insert, storedRecording };
