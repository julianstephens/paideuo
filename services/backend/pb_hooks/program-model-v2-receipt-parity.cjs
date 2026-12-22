/* oxlint-disable import/no-commonjs */
// Owner-scoped, read-only comparison. No receipt creation or acknowledgement.
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const { verifiedEvidence } = require(__hooks + "/program-model-v2-result-integrity.cjs");
const { validateAck } = require(__hooks + "/program-model-v2-completion-protocol.cjs");
const { validateReport } = require(__hooks + "/program-model-v2-device-sync-contract.cjs");
const read = (db, table, params) =>
  db.findRecordsByFilter(table, "program = {:programId} && owner = {:owner}", "id", 0, 0, params);
const hash = (value) => $security.sha256(serialize(value));
const key = (x) => typeof x === "string" && x.length > 0 && x.length <= 240;
const object = (x) => x && typeof x === "object" && !Array.isArray(x);
const identity = (executionId, attemptId) => serialize([executionId, attemptId]);
const fields = (value, allowed) =>
  object(value) && Object.keys(value).every((k) => allowed.includes(k));
const validate = (input) => {
  if (
    !fields(input, ["schemaVersion", "kind", "entries", "reports"]) ||
    input.schemaVersion !== 2 ||
    input.kind !== "v2_receipt_parity_request" ||
    !Array.isArray(input.entries) ||
    input.entries.length > 100 ||
    !Array.isArray(input.reports) ||
    input.reports.length > 1000
  )
    throw new BadRequestError(
      "Invalid V2 receipt parity request (100 attempts / 1000 reports maximum).",
    );
  const attempts = new Set(),
    operations = new Set();
  for (const item of input.entries) {
    if (
      !fields(item, [
        "executionId",
        "attemptId",
        "operationId",
        "localState",
        "localReceiptId",
        "payload",
      ]) ||
      !key(item.executionId) ||
      !key(item.attemptId) ||
      !key(item.operationId) ||
      !key(item.localState) ||
      !(item.localReceiptId === null || key(item.localReceiptId)) ||
      !(item.payload === null || object(item.payload))
    )
      throw new BadRequestError("Invalid local journal entry.");
    const id = identity(item.executionId, item.attemptId);
    if (attempts.has(id) || operations.has(item.operationId))
      throw new BadRequestError("Duplicate local attempt or operation identity.");
    attempts.add(id);
    operations.add(item.operationId);
  }
  const sequences = new Set(),
    reportOperations = new Set();
  for (const item of input.reports) {
    if (
      !fields(item, ["deviceKey", "sequence", "operationId", "localReceiptId", "payload"]) ||
      !key(item.deviceKey) ||
      !Number.isSafeInteger(item.sequence) ||
      item.sequence < 1 ||
      !key(item.operationId) ||
      !(item.localReceiptId === null || key(item.localReceiptId)) ||
      !(item.payload === null || object(item.payload))
    )
      throw new BadRequestError("Invalid local queue report.");
    const id = identity(item.deviceKey, item.sequence);
    if (sequences.has(id) || reportOperations.has(item.operationId))
      throw new BadRequestError("Duplicate local report identity.");
    sequences.add(id);
    reportOperations.add(item.operationId);
  }
};
const group = (rows, keyOf) => {
  const map = new Map();
  for (const row of rows) {
    const k = keyOf(row);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(row);
  }
  return map;
};
const parse = (row, field) => JSON.parse(row.getString(field) || "null");
const verifyStored = (row, programId, publications, reservations) => {
  try {
    const publication = publications.get(row.getString("publication"));
    const executionId = row.getString("execution");
    const reservation = reservations.get(executionId);
    if (!publication || !reservation || publication.getString("reservation") !== executionId)
      return null;
    const snapshot = parse(publication, "snapshot"),
      evidence = parse(row, "evidence");
    if (
      !object(snapshot) ||
      !object(evidence) ||
      snapshot.programId !== programId ||
      snapshot.executionId !== executionId ||
      reservation.getString("staging") !== snapshot.stagingId ||
      evidence.attemptId !== row.getString("attempt_id") ||
      evidence.operationId !== row.getString("operation_id") ||
      evidence.executionRevision !== row.getInt("execution_revision") ||
      evidence.snapshotHash !== row.getString("snapshot_hash") ||
      hash(evidence) !== row.getString("request_hash")
    )
      return null;
    verifiedEvidence(evidence, snapshot, publication.getString("snapshot_hash"), (value) =>
      $security.sha256(value),
    );
    const ack = parse(row, "acknowledgement");
    const decision = validateAck(evidence, ack, snapshot);
    if (decision.decision !== "safe_to_mark_synced" || decision.receiptId !== row.id) return null;
    return evidence;
  } catch {
    return null;
  }
};
const localAttemptValid = (p) => {
  if (
    !object(p) ||
    p.schemaVersion !== 2 ||
    p.kind !== "v2_completion_attempt" ||
    !key(p.logicalKey) ||
    !Number.isSafeInteger(p.executionRevision) ||
    p.executionRevision < 1 ||
    p.state !== "finished" ||
    typeof p.finishedAt !== "string" ||
    Number.isNaN(Date.parse(p.finishedAt)) ||
    !Number.isFinite(p.elapsedMs) ||
    p.elapsedMs < 0 ||
    typeof p.snapshotHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(p.snapshotHash) ||
    !Array.isArray(p.componentResults) ||
    !p.componentResults.length
  )
    return false;
  const components = new Set();
  for (const c of p.componentResults) {
    if (
      !object(c) ||
      !key(c.componentKey) ||
      !key(c.contributionIdentity) ||
      components.has(c.componentKey) ||
      !object(c.result) ||
      hash(c.result) !== c.resultHash
    )
      return false;
    components.add(c.componentKey);
  }
  return true;
};
const reportParity = (records, items) => {
  const bySequence = group(records, (r) =>
    identity(r.getString("device_key"), r.getInt("sequence")),
  );
  const byOperation = group(records, (r) => r.getString("operation_id"));
  const verified = new Map(),
    represented = new Set();
  for (const r of records) {
    const deviceKey = r.getString("device_key"),
      sequence = r.getInt("sequence"),
      operationId = r.getString("operation_id");
    if (
      bySequence.get(identity(deviceKey, sequence)).length !== 1 ||
      byOperation.get(operationId).length !== 1
    )
      continue;
    try {
      const raw = parse(r, "pending_attempt_ids"),
        pendingCount = r.getInt("pending_count");
      const report = {
        schemaVersion: 2,
        kind: "v2_device_queue_observation",
        deviceKey,
        sequence,
        operationId,
        publicationHash: r.getString("publication_hash"),
        pendingAttemptIds: raw === null && pendingCount === 0 ? [] : raw,
        pendingCount,
        queueHash: r.getString("queue_hash"),
      };
      validateReport(report, hash);
      if (hash(report) === r.getString("request_hash")) verified.set(r.id, report);
    } catch {
      /* Invalid historical report remains unverified. */
    }
  }
  const reportResults = items.map((item) => {
    const candidates = bySequence.get(identity(item.deviceKey, item.sequence)) || [];
    const operations = byOperation.get(item.operationId) || [];
    for (const row of [...candidates, ...operations]) represented.add(row.id);
    const result = {
      deviceKey: item.deviceKey,
      sequence: item.sequence,
      operationId: item.operationId,
      status: "missing_server_receipt",
      serverReceiptId: null,
    };
    try {
      validateReport(item.payload, hash);
      if (
        item.payload.deviceKey !== item.deviceKey ||
        item.payload.sequence !== item.sequence ||
        item.payload.operationId !== item.operationId
      )
        throw Error("Local report identity mismatch");
    } catch {
      result.status = "invalid_local_evidence";
      return result;
    }
    if (!candidates.length && !operations.length) return result;
    if (
      candidates.length !== 1 ||
      operations.length !== 1 ||
      candidates[0].id !== operations[0].id
    ) {
      result.status = "conflicting_receipt_identity";
      return result;
    }
    const row = candidates[0],
      saved = verified.get(row.id);
    if (!saved) {
      result.status = "unverifiable_server_receipt";
      return result;
    }
    if (serialize(saved) !== serialize(item.payload)) {
      result.status = "conflicting_attempt_evidence";
      return result;
    }
    if (item.localReceiptId !== null && item.localReceiptId !== row.id) {
      result.status = "conflicting_local_receipt";
      return result;
    }
    result.status = item.localReceiptId === null ? "matched_pending" : "matched_acknowledged";
    result.serverReceiptId = row.id;
    return result;
  });
  return {
    reportResults,
    serverReportCount: records.length,
    unverifiableServerReportCount: records.length - verified.size,
    serverReportsNotRepresentedCount: records.filter((r) => !represented.has(r.id)).length,
  };
};
// Callers must first authorize the owner/program and use the same transaction
// as the queue transition or diagnostics. A row identity alone is not a receipt.
const receiptInventory = (db, programId, owner, table = "paideuo_v2_execution_results") => {
  const params = { programId, owner };
  const records = read(db, table, params);
  const publications = new Map(
    read(db, "paideuo_v2_published_executions", params).map((r) => [r.id, r]),
  );
  const reservations = new Map(
    read(db, "paideuo_v2_execution_reservations", params).map((r) => [r.id, r]),
  );
  const byAttempt = group(records, (r) =>
    identity(r.getString("execution"), r.getString("attempt_id")),
  );
  const byOperation = group(records, (r) => r.getString("operation_id"));
  const verified = new Map();
  for (const row of records) {
    if (
      byAttempt.get(identity(row.getString("execution"), row.getString("attempt_id"))).length !==
        1 ||
      byOperation.get(row.getString("operation_id")).length !== 1
    )
      continue;
    const evidence = verifyStored(row, programId, publications, reservations);
    if (evidence) verified.set(row.id, evidence);
  }
  return { records, byAttempt, byOperation, verified };
};
// The legacy observation protocol uses colon-delimited identities. Never
// treat a delimiter collision as proof of the same execution + attempt tuple.
const verifiedQueueAttemptIds = (db, programId, owner) => {
  const { records, verified } = receiptInventory(db, programId, owner);
  const byQueueId = group(
    records,
    (r) => r.getString("execution") + ":" + r.getString("attempt_id"),
  );
  return new Set(
    [...byQueueId.entries()]
      .filter(
        ([, matches]) =>
          matches.length === 1 &&
          !matches[0].getString("execution").includes(":") &&
          verified.has(matches[0].id),
      )
      .map(([id]) => id),
  );
};
const compareTo = (event, rehearsal) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  validate(input);
  if (rehearsal && input.reports.length)
    throw new BadRequestError("Rehearsal accepts completion evidence only.");
  let data;
  event.app.runInTransaction((tx) => {
    const params = { programId, owner };
    if (
      !tx.findRecordsByFilter(
        "paideuo_programs",
        "id = {:programId} && owner = {:owner}",
        "id",
        0,
        0,
        params,
      ).length
    )
      throw new NotFoundError("Program not found.");
    const harness = rehearsal
      ? require(__hooks + "/program-model-v2-completion-rehearsal.cjs")
      : null;
    if (harness) harness.requireScope(event, tx, programId, owner);
    const { records, byAttempt, byOperation, verified } = receiptInventory(
      tx,
      programId,
      owner,
      harness?.table,
    );
    const represented = new Set();
    const results = input.entries.map((item) => {
      const candidates = byAttempt.get(identity(item.executionId, item.attemptId)) || [];
      const operations = byOperation.get(item.operationId) || [];
      for (const row of [...candidates, ...operations]) represented.add(row.id);
      const result = {
        executionId: item.executionId,
        attemptId: item.attemptId,
        operationId: item.operationId,
        localState: item.localState,
        status: "missing_server_receipt",
        serverReceiptId: null,
      };
      const payload = item.payload;
      if (
        !localAttemptValid(payload) ||
        payload.programId !== programId ||
        payload.executionId !== item.executionId ||
        payload.attemptId !== item.attemptId ||
        payload.operationId !== item.operationId ||
        !(
          (item.localState === "pending" && item.localReceiptId === null) ||
          (item.localState === "acknowledged" && key(item.localReceiptId))
        )
      ) {
        result.status = "invalid_local_evidence";
        return result;
      }
      if (!candidates.length && !operations.length) return result;
      if (
        candidates.length !== 1 ||
        operations.length !== 1 ||
        candidates[0].id !== operations[0].id
      ) {
        result.status = "conflicting_receipt_identity";
        return result;
      }
      const row = candidates[0],
        stored = verified.get(row.id);
      if (!stored) {
        result.status = "unverifiable_server_receipt";
        return result;
      }
      if (serialize(payload) !== serialize(stored)) {
        result.status = "conflicting_attempt_evidence";
        return result;
      }
      if (item.localState === "acknowledged" && item.localReceiptId !== row.id) {
        result.status = "conflicting_local_receipt";
        return result;
      }
      result.status = item.localState === "pending" ? "matched_pending" : "matched_acknowledged";
      result.serverReceiptId = row.id;
      return result;
    });
    data = {
      schemaVersion: 2,
      kind: "v2_receipt_parity_preview",
      programId,
      ownerId: owner,
      results,
      ...reportParity(
        harness ? [] : read(tx, "paideuo_v2_device_sync_reports", params),
        input.reports,
      ),
      serverReceiptCount: records.length,
      unverifiableServerReceiptCount: records.length - verified.size,
      serverReceiptsNotRepresentedCount: records.filter((r) => !represented.has(r.id)).length,
      ready: false,
      executionEnabled: false,
      completionEnabled: false,
      enrolledDeviceSetVerified: false,
      offlineSyncAuthority: "unverified",
    };
  });
  return event.json(200, data);
};
const compare = (event) => compareTo(event, false);
const compareRehearsal = (event) => compareTo(event, true);
module.exports = { compare, compareRehearsal, verifiedQueueAttemptIds };
