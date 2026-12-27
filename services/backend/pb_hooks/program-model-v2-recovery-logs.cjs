/* oxlint-disable import/no-commonjs */
// One append-only evidence chain per athlete/occurrence. A correction stays
// bound to the original snapshot; a revision can never silently reattribute it.
const { serialize } = require("./program-model-v2-domain.cjs");
const { fields, key, integer, ref } = require("./program-model-v2-planning-library.cjs");
const { validLifecycle } = require("./component-execution.cjs");
const table = "paideuo_v2_recovery_logs";
const hash = (value) => $security.sha256(serialize(value));
const same = (a, b) => serialize(a) === serialize(b);
const digest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const date = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(Date.parse(value)).toISOString().slice(0, 10) === value;
const bad = (message = "Invalid recovery log request.") => {
  throw new BadRequestError(message);
};
const conflict = (message = "Recovery log history requires reconciliation.") => {
  throw new ApiError(409, message);
};
const validActivity = (entry) => {
  if (!fields(entry, ["componentKey", "status", "resolvedAt"], ["reason", "actualDurationSeconds"]))
    return false;
  const { componentKey, actualDurationSeconds, ...lifecycle } = entry;
  return (
    typeof componentKey === "string" &&
    /^recovery:[a-f0-9]{64}$/.test(componentKey) &&
    validLifecycle(lifecycle) &&
    (!Object.hasOwn(entry, "actualDurationSeconds") ||
      (["completed_as_prescribed", "modified"].includes(entry.status) &&
        integer(actualDurationSeconds, 0, 86400)))
  );
};
const validRequest = (input) =>
  fields(input, [
    "schemaVersion",
    "occurrenceKey",
    "snapshotHash",
    "date",
    "expectedVersion",
    "operationId",
    "activities",
    "notes",
  ]) &&
  input.schemaVersion === 1 &&
  digest(input.occurrenceKey) &&
  digest(input.snapshotHash) &&
  date(input.date) &&
  integer(input.expectedVersion, 0, 2147483646) &&
  key(input.operationId) &&
  Array.isArray(input.activities) &&
  input.activities.length >= 1 &&
  input.activities.length <= 100 &&
  input.activities.every(validActivity) &&
  new Set(input.activities.map((a) => a.componentKey)).size === input.activities.length &&
  typeof input.notes === "string" &&
  input.notes.length <= 10000 &&
  serialize(input).length <= 250000;

// Historical snapshots are verified independently of the current library head
// and publication. Every receipt retains the complete server-verified content.
const validSnapshot = (snapshot) => {
  if (
    !fields(snapshot, [
      "schemaVersion",
      "occurrenceKey",
      "programId",
      "cycleKey",
      "day",
      "date",
      "timezone",
      "kind",
      "protectedRest",
      "protocol",
      "title",
      "purpose",
      "activities",
      "assessments",
      "snapshotHash",
    ])
  )
    return false;
  const { snapshotHash, ...body } = snapshot;
  return (
    snapshot.schemaVersion === 1 &&
    digest(snapshotHash) &&
    digest(snapshot.occurrenceKey) &&
    typeof snapshot.programId === "string" &&
    snapshot.programId.length > 0 &&
    typeof snapshot.cycleKey === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(snapshot.cycleKey) &&
    integer(snapshot.day, 1, 100000) &&
    date(snapshot.date) &&
    typeof snapshot.timezone === "string" &&
    ["rest", "mixed"].includes(snapshot.kind) &&
    typeof snapshot.protectedRest === "boolean" &&
    ref(snapshot.protocol) &&
    typeof snapshot.title === "string" &&
    typeof snapshot.purpose === "string" &&
    Array.isArray(snapshot.activities) &&
    snapshot.activities.length >= 1 &&
    snapshot.activities.length <= 100 &&
    snapshot.activities.every(
      (a, index) =>
        fields(a, ["componentKey", "title"], ["durationMinutes", "instructions"]) &&
        a.componentKey === "recovery:" + hash({ reference: snapshot.protocol, index }) &&
        typeof a.title === "string" &&
        a.title.length > 0 &&
        (!Object.hasOwn(a, "durationMinutes") || integer(a.durationMinutes, 1, 1440)) &&
        (!Object.hasOwn(a, "instructions") || typeof a.instructions === "string"),
    ) &&
    Array.isArray(snapshot.assessments) &&
    snapshot.assessments.every((a) => typeof a === "string") &&
    snapshot.occurrenceKey ===
      hash({ programId: snapshot.programId, cycleKey: snapshot.cycleKey, day: snapshot.day }) &&
    snapshotHash === hash(body)
  );
};
const normalize = (input, snapshot) => {
  if (
    !validSnapshot(snapshot) ||
    !validRequest(input) ||
    input.occurrenceKey !== snapshot.occurrenceKey ||
    input.date !== snapshot.date ||
    input.snapshotHash !== snapshot.snapshotHash ||
    input.activities.length !== snapshot.activities.length
  )
    return null;
  const activityByKey = new Map(input.activities.map((entry) => [entry.componentKey, entry]));
  const activities = snapshot.activities.map((entry) => activityByKey.get(entry.componentKey));
  if (activities.some((entry) => !entry)) return null;
  return activities;
};
const find = (db, owner, filter, params) =>
  db.findRecordsByFilter(table, "owner = {:owner} && " + filter, "id", 0, 0, { owner, ...params });
const readRecord = (row, owner) => {
  let request, payload;
  try {
    request = JSON.parse(row.getString("request"));
    payload = JSON.parse(row.getString("payload"));
  } catch {
    conflict();
  }
  const contentHash = row.getString("content_hash");
  if (
    !validRequest(request) ||
    !fields(payload, [
      "schemaVersion",
      "occurrenceKey",
      "snapshotHash",
      "date",
      "version",
      "operationId",
      "recordedAt",
      "snapshot",
      "activities",
      "notes",
    ]) ||
    row.getString("owner") !== owner ||
    row.getString("occurrence_key") !== request.occurrenceKey ||
    row.getString("scheduled_date") !== request.date ||
    row.getInt("version") !== request.expectedVersion + 1 ||
    row.getString("operation_id") !== request.operationId ||
    row.getString("request_hash") !== hash(request) ||
    contentHash !== hash(payload) ||
    payload.schemaVersion !== 1 ||
    payload.occurrenceKey !== request.occurrenceKey ||
    payload.snapshotHash !== request.snapshotHash ||
    payload.date !== request.date ||
    payload.version !== request.expectedVersion + 1 ||
    payload.operationId !== request.operationId ||
    !integer(payload.recordedAt, 1, Number.MAX_SAFE_INTEGER) ||
    payload.notes !== request.notes ||
    !normalize(request, payload.snapshot) ||
    !same(payload.activities, normalize(request, payload.snapshot))
  )
    conflict();
  return { request, receipt: { ...payload, contentHash } };
};
const chain = (db, owner, occurrenceKey) => {
  const entries = find(db, owner, "occurrence_key = {:occurrenceKey}", { occurrenceKey })
    .map((row) => readRecord(row, owner))
    .sort((a, b) => a.receipt.version - b.receipt.version);
  const first = entries[0]?.receipt;
  if (
    entries.some(
      ({ receipt }, i) =>
        receipt.occurrenceKey !== occurrenceKey ||
        receipt.version !== i + 1 ||
        !same(receipt.snapshot, first.snapshot),
    ) ||
    new Set(entries.map(({ receipt }) => receipt.operationId)).size !== entries.length
  )
    conflict();
  return entries;
};
const history = (db, owner, occurrenceKey) => {
  if (!digest(occurrenceKey)) bad("Provide a recovery occurrence key.");
  const versions = chain(db, owner, occurrenceKey).map((entry) => entry.receipt);
  return { occurrenceKey, latest: versions.at(-1) ?? null, versions };
};
const get = (app, owner, { occurrenceKey }) => {
  let result;
  app.runInTransaction((db) => {
    result = history(db, owner, occurrenceKey);
  });
  return result;
};
const list = (app, owner, { start, end }) => {
  if (
    !date(start) ||
    !date(end) ||
    end < start ||
    Date.parse(end) - Date.parse(start) > 41 * 86400000
  )
    bad("Choose a valid recovery log range of up to 42 days.");
  let logs;
  app.runInTransaction((db) => {
    const rows = find(db, owner, "scheduled_date >= {:start} && scheduled_date <= {:end}", {
      start,
      end,
    });
    const keys = new Set(rows.map((row) => readRecord(row, owner).receipt.occurrenceKey));
    logs = [...keys]
      .map((occurrenceKey) => {
        const latest = history(db, owner, occurrenceKey).latest;
        if (!latest || latest.date < start || latest.date > end) conflict();
        return latest;
      })
      .sort(
        (a, b) => a.date.localeCompare(b.date) || a.occurrenceKey.localeCompare(b.occurrenceKey),
      );
  });
  return { start, end, logs };
};
const save = (app, owner, input) => {
  if (!validRequest(input)) bad();
  let result;
  app.runInTransaction((db) => {
    const prior = find(db, owner, "operation_id = {:operationId}", {
      operationId: input.operationId,
    });
    if (prior.length > 1) conflict();
    if (prior.length) {
      const matched = readRecord(prior[0], owner);
      if (!same(matched.request, input)) conflict("Recovery log operation identity was reused.");
      const verified = history(db, owner, input.occurrenceKey).versions[
        matched.receipt.version - 1
      ];
      if (!same(verified, matched.receipt)) conflict();
      result = { ...verified, replayed: true };
      return;
    }
    const current = history(db, owner, input.occurrenceKey).latest;
    if ((current?.version ?? 0) !== input.expectedVersion)
      conflict("Recovery log version changed; refresh before editing.");
    // Only the first log requires a currently selected publication. A
    // correction is bound to the stored original snapshot, even if removed.
    if (current && (current.snapshotHash !== input.snapshotHash || current.date !== input.date))
      conflict(
        "Existing recovery evidence belongs to a different prescription; reconcile before logging.",
      );
    const snapshot =
      current?.snapshot ?? require("./schedule-overview.cjs").recoverySnapshot(db, owner, input);
    const activities = normalize(input, snapshot);
    if (!activities)
      bad("Recovery activity outcomes must match every activity in the exact snapshot.");
    const payload = {
      schemaVersion: 1,
      occurrenceKey: input.occurrenceKey,
      snapshotHash: input.snapshotHash,
      date: input.date,
      version: input.expectedVersion + 1,
      operationId: input.operationId,
      recordedAt: Date.now(),
      snapshot,
      activities,
      notes: input.notes,
    };
    if (serialize(payload).length > 1000000) throw new ApiError(413, "Recovery log is too large.");
    const contentHash = hash(payload);
    db.save(
      new Record(db.findCollectionByNameOrId(table), {
        owner,
        occurrence_key: input.occurrenceKey,
        scheduled_date: input.date,
        version: payload.version,
        operation_id: input.operationId,
        request_hash: hash(input),
        content_hash: contentHash,
        request: input,
        payload,
      }),
    );
    result = { ...payload, contentHash, replayed: false };
  });
  return result;
};
module.exports = { get, list, save, validRequest, validSnapshot, normalize };
