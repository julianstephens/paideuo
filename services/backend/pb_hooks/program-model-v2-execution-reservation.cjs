/* oxlint-disable import/no-commonjs */
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const { visibleStaging } = require(__hooks + "/program-model-v2-consumer.cjs");
const find = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const stagingState = (rows) =>
  rows
    .map((r) => ({
      id: r.id,
      program: r.getString("program"),
      owner: r.getString("owner"),
      logicalKey: r.getString("logical_key"),
      hostIdentity: r.getString("host_identity"),
      plannedLocalDate: r.getString("planned_local_date"),
      timezone: r.getString("timezone"),
      state: r.getString("state"),
      revision: r.getInt("revision"),
      preflightHash: r.getString("preflight_hash"),
      members: JSON.parse(r.getString("member_snapshots") || "null"),
    }))
    .sort((a, b) => a.logicalKey.localeCompare(b.logicalKey) || a.id.localeCompare(b.id));
const snapshotHash = (items) => $security.sha256(serialize(items));
const eligible = (tx, programId, owner) => {
  const programs = find(tx, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (!programs.length) throw new NotFoundError("Program not found.");
  if (!["active", "draft"].includes(programs[0].getString("status")))
    throw new ApiError(409, "Program is not editable.");
  const schedules = find(tx, "paideuo_program_schedules", "program = {:programId}", { programId });
  if (schedules.length)
    throw new ApiError(409, "V1 schedule blocks V2 execution identity reservation.");
  if (
    find(tx, "paideuo_v2_legacy_execution_identities", "program = {:programId}", { programId })
      .length
  )
    throw new ApiError(409, "Legacy identity claims require explicit execution reconciliation.");
  if (
    find(tx, "paideuo_v2_compositions", "program = {:programId} && owner = {:owner}", {
      programId,
      owner,
    }).length
  )
    throw new ApiError(409, "Existing compositions require reconciliation.");
  const staged = find(
    tx,
    "paideuo_v2_execution_staging",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  if (!staged.length) throw new ApiError(409, "No staged V2 workouts.");
  // A row inserted outside the staging transaction is insufficient evidence.
  // Every staging identity must be backed by its immutable stage receipt.
  const receipts = find(tx, "paideuo_v2_revisions", "program = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  for (const row of staged) {
    visibleStaging(row);
    const receipt = receipts.find(
      (r) =>
        r.getString("kind") === "stage" &&
        r.getString("operation_id") === row.getString("operation_id"),
    );
    const after = receipt ? JSON.parse(receipt.getString("after_state") || "null") : null;
    if (
      !after?.result ||
      !Array.isArray(after.result.stagingIds) ||
      !after.result.stagingIds.includes(row.id) ||
      after.result.revisionHash !== row.getString("preflight_hash")
    )
      throw new ApiError(409, "Staged execution identity lacks authoritative receipt.");
  }
  const items = stagingState(staged);
  if (
    items.some(
      (item) =>
        item.state !== "staged" ||
        item.owner !== owner ||
        item.program !== programId ||
        !Array.isArray(item.members) ||
        !item.members.length,
    )
  )
    throw new ApiError(409, "Staged V2 identities require reconciliation.");
  const seen = new Set();
  for (const item of items) {
    if (seen.has(item.logicalKey)) throw new ApiError(409, "Duplicate staged host.");
    seen.add(item.logicalKey);
  }
  return items;
};
const reserveInTransaction = (tx, programId, owner, input) => {
  const requestHash = $security.sha256(serialize(input));
  let result,
    replayed = false;
  const programs = find(tx, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (!programs.length) throw new NotFoundError("Program not found.");
  const receipts = find(tx, "paideuo_v2_revisions", "program = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  const replay = receipts.find((r) => r.getString("operation_id") === input.operationId);
  if (replay) {
    if (replay.getString("kind") !== "stage" || replay.getString("request_hash") !== requestHash)
      throw new ApiError(409, "Operation ID reused with different content.");
    const after = JSON.parse(replay.getString("after_state") || "null");
    if (!after?.reservationResult) throw new ApiError(409, "Reservation receipt is incomplete.");
    result = after.reservationResult;
    replayed = true;
    return { result, replayed };
  }
  const items = eligible(tx, programId, owner);
  const authoritativeHash = snapshotHash(items);
  if (authoritativeHash !== input.expectedStagingHash)
    throw new ApiError(409, "Staging state changed since identity reservation preview.");
  if (
    find(tx, "paideuo_v2_execution_reservations", "program = {:programId} && owner = {:owner}", {
      programId,
      owner,
    }).length
  )
    throw new ApiError(409, "Execution identities are already reserved.");
  const reserved = [];
  for (const item of items) {
    const record = new Record(tx.findCollectionByNameOrId("paideuo_v2_execution_reservations"), {
      owner,
      program: programId,
      staging: item.id,
      logical_key: item.logicalKey,
      execution_key: "reservation:" + item.id,
      snapshot_hash: $security.sha256(serialize(item)),
      operation_id: input.operationId,
      state: "reserved",
      revision: 1,
    });
    tx.save(record);
    // The generated identity is assigned by PocketBase at save time. A
    // collision with an adopted legacy ID must roll back the whole transaction.
    if (find(tx, "paideuo_v2_legacy_execution_identities", "id = {:id}", { id: record.id }).length)
      throw new ApiError(409, "Execution identity collides with a legacy claim.");
    reserved.push({
      executionId: record.id,
      executionKey: record.getString("execution_key"),
      stagingId: item.id,
      logicalKey: item.logicalKey,
    });
  }
  result = {
    kind: "v2_execution_identity_reservation",
    programId,
    status: "reserved",
    published: false,
    executable: false,
    offlineSyncAuthority: "unverified",
    stagingHash: authoritativeHash,
    reservations: reserved,
  };
  tx.save(
    new Record(tx.findCollectionByNameOrId("paideuo_v2_revisions"), {
      owner,
      program: programId,
      operation_id: input.operationId,
      request_hash: requestHash,
      kind: "stage",
      reason: "Reserve non-executable V2 execution identities",
      before_state: { stagingHash: authoritativeHash, reservationCount: 0 },
      after_state: { reservationResult: result },
      affected_ids: reserved.map((r) => r.executionId),
    }),
  );
  return { result, replayed };
};
const reserve = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !["operationId", "expectedStagingHash"].includes(k)) ||
    typeof input.operationId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(input.operationId) ||
    typeof input.expectedStagingHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(input.expectedStagingHash)
  )
    throw new BadRequestError("Invalid V2 identity reservation request.");
  let outcome;
  event.app.runInTransaction((tx) => {
    outcome = reserveInTransaction(tx, programId, owner, input);
  });
  const { result, replayed } = outcome;
  return event.json(replayed ? 200 : 201, { ...result, replayed });
};
const preview = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const items = eligible(event.app, programId, owner);
  const reservations = find(
    event.app,
    "paideuo_v2_execution_reservations",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  return event.json(200, {
    kind: "v2_execution_identity_reservation_preview",
    ready: reservations.length === 0,
    commitEnabled: false,
    published: false,
    executable: false,
    offlineSyncAuthority: "unverified",
    stagingHash: snapshotHash(items),
    stagingCount: items.length,
    conflicts: reservations.length ? [{ code: "identities_already_reserved" }] : [],
  });
};
module.exports = { reserve, preview, stagingState, reserveInTransaction, eligible, snapshotHash };
