/* oxlint-disable import/no-commonjs */
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const { verifiedQueueAttemptIds } = require(__hooks + "/program-model-v2-receipt-parity.cjs");
const { validateReport, checkTransition } = require(
  __hooks + "/program-model-v2-device-sync-contract.cjs",
);
const rows = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const hash = (x) => $security.sha256(serialize(x));
const context = (db, programId, owner) => {
  const params = { programId, owner };
  if (!rows(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", params).length)
    throw new NotFoundError("Program not found.");
  const schedules = rows(db, "paideuo_program_schedules", "program = {:programId}", { programId });
  if (schedules.length)
    require(__hooks + "/program-model-v2-migration-observation.cjs").requireMigrationObservation(
      db,
      programId,
      owner,
      schedules,
      "V1 schedule blocks V2 device sync observations.",
    );
  const published = rows(
    db,
    "paideuo_v2_published_executions",
    "program = {:programId} && owner = {:owner}",
    params,
  );
  if (!published.length) throw new ApiError(409, "No published V2 execution identity inventory.");
  const fingerprint = hash(
    published
      .map((row) => [
        row.id,
        row.getString("reservation"),
        row.getString("snapshot_hash"),
        row.getInt("revision"),
      ])
      .sort((a, b) => a[0].localeCompare(b[0])),
  );
  const reports = rows(
    db,
    "paideuo_v2_device_sync_reports",
    "program = {:programId} && owner = {:owner}",
    params,
  );
  return { fingerprint, reports };
};
const hydrate = (row) => {
  const count = row.getInt("pending_count");
  const raw = JSON.parse(row.getString("pending_attempt_ids") || "null");
  const ids = raw === null && count === 0 ? [] : raw;
  if (!Array.isArray(ids) || ids.length !== count || hash(ids) !== row.getString("queue_hash"))
    throw new ApiError(409, "Stored device observation requires reconciliation.");
  return {
    deviceKey: row.getString("device_key"),
    sequence: row.getInt("sequence"),
    pendingAttemptIds: ids,
    pendingCount: count,
    queueHash: row.getString("queue_hash"),
    publicationHash: row.getString("publication_hash"),
    recordId: row.id,
  };
};
const summary = (fingerprint, reports) => {
  const latest = new Map();
  for (const report of reports) {
    const item = hydrate(report);
    const current = latest.get(item.deviceKey);
    if (current && item.sequence === current.sequence)
      throw new ApiError(409, "Duplicate device sequence requires evidence reconciliation.");
    if (!current || item.sequence > current.sequence) latest.set(item.deviceKey, item);
  }
  const devices = [...latest.values()]
    .sort((a, b) => a.deviceKey.localeCompare(b.deviceKey))
    .map(({ pendingAttemptIds, ...item }) => ({
      ...item,
      pendingAttemptIds,
      stale: item.publicationHash !== fingerprint,
    }));
  // A device may be offline, unregistered, or withholding its queue.
  // Even a report with no pending attempts is insufficient to enable V2.
  return {
    schemaVersion: 2,
    kind: "v2_device_cutover_preflight",
    publicationHash: fingerprint,
    reportedDeviceCount: devices.length,
    devices,
    ready: false,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    enrolledDeviceSetVerified: false,
    conflicts: [{ code: "device_enrollment_and_offline_evidence_not_verified" }],
  };
};
const preview = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const { fingerprint, reports } = context(event.app, programId, owner);
  return event.json(200, { programId, ...summary(fingerprint, reports) });
};
const report = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id,
    input = event.requestInfo().body;
  try {
    validateReport(input, hash);
  } catch {
    throw new BadRequestError("Invalid device queue observation.");
  }
  let result,
    status = 201;
  event.app.runInTransaction((tx) => {
    const { fingerprint, reports } = context(tx, programId, owner);
    const requestHash = hash(input);
    const matching = reports.filter((r) => r.getString("operation_id") === input.operationId);
    if (matching.length > 1) throw new ApiError(409, "Ambiguous device operation receipt.");
    const receipt = matching[0];
    if (receipt) {
      const saved = hydrate(receipt);
      if (
        saved.deviceKey !== input.deviceKey ||
        saved.sequence !== input.sequence ||
        saved.publicationHash !== input.publicationHash ||
        saved.queueHash !== input.queueHash ||
        saved.pendingCount !== input.pendingCount ||
        serialize(saved.pendingAttemptIds) !== serialize(input.pendingAttemptIds) ||
        reports.filter(
          (r) =>
            r.getString("device_key") === input.deviceKey &&
            r.getInt("sequence") === input.sequence,
        ).length !== 1 ||
        receipt.getString("request_hash") !== requestHash
      )
        throw new ApiError(409, "Device operation ID reused with different evidence.");
      result = {
        schemaVersion: 2,
        kind: "v2_device_queue_receipt",
        programId,
        deviceKey: input.deviceKey,
        sequence: input.sequence,
        operationId: input.operationId,
        publicationHash: input.publicationHash,
        queueHash: input.queueHash,
        pendingCount: input.pendingCount,
        receiptId: receipt.id,
        replayed: true,
        ready: false,
        offlineSyncAuthority: "unverified",
      };
      status = 200;
      return;
    }
    if (input.publicationHash !== fingerprint)
      throw new ApiError(409, "Device observed an outdated publication inventory.");
    const observed = reports.filter((r) => r.getString("device_key") === input.deviceKey);
    const last = observed.sort((a, b) => b.getInt("sequence") - a.getInt("sequence"))[0];
    const previous = last ? hydrate(last) : null;
    if (new Set(observed.map((r) => r.getInt("sequence"))).size !== observed.length)
      throw new ApiError(409, "Ambiguous device report sequence.");
    if (last) {
      const priorRequest = {
        schemaVersion: 2,
        kind: "v2_device_queue_observation",
        deviceKey: previous.deviceKey,
        sequence: previous.sequence,
        operationId: last.getString("operation_id"),
        publicationHash: previous.publicationHash,
        pendingAttemptIds: previous.pendingAttemptIds,
        pendingCount: previous.pendingCount,
        queueHash: previous.queueHash,
      };
      try {
        validateReport(priorRequest, hash);
      } catch {
        throw new ApiError(409, "Previous device report requires reconciliation.");
      }
      if (hash(priorRequest) !== last.getString("request_hash"))
        throw new ApiError(409, "Previous device report fingerprint requires reconciliation.");
    }
    const receipted = verifiedQueueAttemptIds(tx, programId, owner);
    try {
      checkTransition(previous, input, receipted);
    } catch (error) {
      throw new ApiError(409, error.message);
    }
    const record = new Record(tx.findCollectionByNameOrId("paideuo_v2_device_sync_reports"), {
      owner,
      program: programId,
      device_key: input.deviceKey,
      sequence: input.sequence,
      operation_id: input.operationId,
      request_hash: requestHash,
      publication_hash: fingerprint,
      pending_attempt_ids: input.pendingAttemptIds,
      pending_count: input.pendingCount,
      queue_hash: input.queueHash,
    });
    tx.save(record);
    result = {
      schemaVersion: 2,
      kind: "v2_device_queue_receipt",
      programId,
      deviceKey: input.deviceKey,
      sequence: input.sequence,
      operationId: input.operationId,
      publicationHash: fingerprint,
      queueHash: input.queueHash,
      pendingCount: input.pendingCount,
      receiptId: record.id,
      replayed: false,
      ready: false,
      offlineSyncAuthority: "unverified",
    };
  });
  return event.json(status, result);
};
module.exports = { preview, report, context, summary };
