/* oxlint-disable import/no-commonjs */
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const { validateAck } = require(__hooks + "/program-model-v2-completion-protocol.cjs");
const { validatePublishedExecution } = require(
  __hooks + "/program-model-v2-published-execution-contract.cjs",
);
const read = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const checksum = (value) => $security.sha256(serialize(value));
const { verifiedEvidence, acknowledgement } = require(
  __hooks + "/program-model-v2-result-integrity.cjs",
);
// The normal endpoint retains its original authority checks. Only the separate
// rehearsal route can select the isolated fixture table, never a request flag.
const submitTo = (event, rehearsal) => {
  const programId = event.request.pathValue("programId"),
    executionId = event.request.pathValue("executionId"),
    owner = event.auth.id,
    input = event.requestInfo().body;
  const harness = rehearsal
    ? require(__hooks + "/program-model-v2-completion-rehearsal.cjs")
    : null;
  const table = harness ? harness.table : "paideuo_v2_execution_results";
  let result,
    replayed = false;
  event.app.runInTransaction((tx) => {
    const params = { programId, owner };
    if (!read(tx, "paideuo_programs", "id = {:programId} && owner = {:owner}", params).length)
      throw new NotFoundError("Program not found.");
    if (harness) harness.requireScope(event, tx, programId, owner);
    else if (
      read(tx, "paideuo_program_schedules", "program = {:programId}", { programId }).length &&
      !require(__hooks + "/program-model-v2-cutover.cjs").marker(tx, programId)
    )
      throw new ApiError(409, "V1 schedule blocks V2 result submissions.");
    const [reservation] = read(
      tx,
      "paideuo_v2_execution_reservations",
      "id = {:executionId} && program = {:programId} && owner = {:owner}",
      { ...params, executionId },
    );
    const [publication] = read(
      tx,
      "paideuo_v2_published_executions",
      "reservation = {:executionId} && program = {:programId} && owner = {:owner}",
      { ...params, executionId },
    );
    if (!reservation || !publication) throw new NotFoundError("Published execution not found.");
    let snapshot;
    try {
      snapshot = JSON.parse(publication.getString("snapshot") || "null");
    } catch {
      throw new ApiError(409, "Published execution requires reconciliation.");
    }
    validatePublishedExecution(snapshot);
    if (
      snapshot.executionId !== executionId ||
      snapshot.programId !== programId ||
      publication.getString("snapshot_hash") !== checksum(snapshot) ||
      reservation.getString("staging") !== snapshot.stagingId
    )
      throw new ApiError(409, "Published execution provenance requires reconciliation.");
    // Fail closed before checking idempotency or accepting any evidence:
    // old receipts cannot bypass revoked authorization in a future cutover.
    if (harness) {
      if (
        snapshot.executionEnabled !== false ||
        snapshot.completionEnabled !== false ||
        snapshot.offlineSyncAuthority !== "unverified" ||
        !harness.fixtureValid(input, snapshot)
      )
        throw new ApiError(409, "Invalid completion rehearsal evidence.");
    } else {
      const runtime = require(__hooks + "/program-model-v2-runtime.cjs");
      const access = runtime.access(tx, programId, owner, {
        snapshot,
        snapshotHash: publication.getString("snapshot_hash"),
      });
      if (!access.enabled)
        throw new ApiError(409, "V2 completion is disabled pending runtime activation.");
      if (!runtime.validateRuntimeEvidence(input, snapshot))
        throw new ApiError(409, "Invalid V2 workout result evidence.");
      if (access.native)
        require(__hooks + "/program-model-v2-native-read.cjs").assertResult(snapshot, input);
    }
    try {
      verifiedEvidence(input, snapshot, publication.getString("snapshot_hash"), (value) =>
        $security.sha256(value),
      );
    } catch {
      throw new ApiError(
        409,
        harness
          ? "Completion rehearsal evidence does not match publication."
          : "Workout evidence does not match publication.",
      );
    }
    const inputHash = checksum(input);
    const existing = read(tx, table, "program = {:programId} && owner = {:owner}", params);
    const sameOperation = existing.find((r) => r.getString("operation_id") === input.operationId);
    if (sameOperation) {
      if (
        sameOperation.getString("request_hash") !== inputHash ||
        sameOperation.getString("attempt_id") !== input.attemptId ||
        sameOperation.getString("execution") !== executionId
      )
        throw new ApiError(409, "Operation ID reused with different attempt evidence.");
      const original = JSON.parse(sameOperation.getString("acknowledgement") || "null");
      result = { ...original, status: "replayed" };
      const decision = validateAck(input, result, snapshot);
      if (decision.decision !== "safe_to_mark_synced" || decision.receiptId !== sameOperation.id)
        throw new ApiError(409, "Stored completion receipt requires reconciliation.");
      replayed = true;
      return;
    }
    if (
      existing.some(
        (r) =>
          r.getString("execution") === executionId && r.getString("attempt_id") === input.attemptId,
      )
    )
      throw new ApiError(409, "Attempt ID is already associated with different evidence.");
    if (existing.some((r) => r.getString("execution") === executionId))
      throw new ApiError(409, "Execution already has a completion receipt.");
    const record = new Record(tx.findCollectionByNameOrId(table), {
      owner,
      program: programId,
      execution: executionId,
      publication: publication.id,
      attempt_id: input.attemptId,
      operation_id: input.operationId,
      request_hash: inputHash,
      snapshot_hash: input.snapshotHash,
      evidence: input,
      acknowledgement: {},
      execution_revision: input.executionRevision,
    });
    // PocketBase otherwise assigns the record ID during save, too late to build
    // an acknowledgement that names the same durable row. Allocate it explicitly.
    const receiptId = $security.randomStringWithAlphabet(
      15,
      "abcdefghijklmnopqrstuvwxyz0123456789",
    );
    record.set("id", receiptId);
    result = acknowledgement(input, receiptId, "accepted");
    const decision = validateAck(input, result, snapshot);
    if (decision.decision !== "safe_to_mark_synced" || decision.receiptId !== receiptId)
      throw Error("Completion receipt could not be verified.");
    record.set("acknowledgement", result);
    tx.save(record);
    if (record.id !== receiptId) throw Error("Persisted completion receipt identity changed.");
  });
  return event.json(replayed ? 200 : 201, result);
};
const submit = (event) => submitTo(event, false);
const submitRehearsal = (event) => submitTo(event, true);
module.exports = { submit, submitRehearsal, verifiedEvidence, acknowledgement };
