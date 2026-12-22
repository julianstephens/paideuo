/* oxlint-disable import/no-commonjs */
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const { validatePublishedExecution } = require(
  __hooks + "/program-model-v2-published-execution-contract.cjs",
);
const { visibleStaging } = require(__hooks + "/program-model-v2-consumer.cjs");
const find = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const owned = (db, programId, owner) => {
  const [program] = find(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (!program) throw new NotFoundError("Program not found.");
  if (!["draft", "active"].includes(program.getString("status")))
    throw new ApiError(409, "Program is not editable.");
  return program;
};
const entries = (db, programId, owner) => {
  owned(db, programId, owner);
  if (find(db, "paideuo_program_schedules", "program = {:programId}", { programId }).length)
    throw new ApiError(409, "A V1 schedule blocks V2 publication.");
  if (
    find(db, "paideuo_v2_legacy_execution_identities", "program = {:programId}", { programId })
      .length
  )
    throw new ApiError(409, "Legacy identity claims require explicit publication reconciliation.");
  if (
    find(db, "paideuo_v2_compositions", "program = {:programId} && owner = {:owner}", {
      programId,
      owner,
    }).length
  )
    throw new ApiError(409, "Existing compositions require impact review.");
  const stages = find(
    db,
    "paideuo_v2_execution_staging",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  const reservations = find(
    db,
    "paideuo_v2_execution_reservations",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  if (!stages.length || !reservations.length || stages.length !== reservations.length)
    throw new ApiError(409, "Complete staging and reservations are required.");
  const receipts = find(db, "paideuo_v2_revisions", "program = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  const stageById = new Map(stages.map((row) => [row.id, row]));
  const covered = new Set(),
    logical = new Set(),
    snapshots = [];
  for (const reservation of reservations) {
    const stage = stageById.get(reservation.getString("staging"));
    if (
      !stage ||
      covered.has(stage.id) ||
      reservation.getString("state") !== "reserved" ||
      reservation.getString("owner") !== owner ||
      reservation.getString("program") !== programId
    )
      throw new ApiError(409, "Invalid reserved execution identity.");
    covered.add(stage.id);
    const item = visibleStaging(stage);
    const state = {
      id: stage.id,
      program: programId,
      owner,
      logicalKey: stage.getString("logical_key"),
      hostIdentity: stage.getString("host_identity"),
      plannedLocalDate: stage.getString("planned_local_date"),
      timezone: stage.getString("timezone"),
      state: stage.getString("state"),
      revision: stage.getInt("revision"),
      preflightHash: stage.getString("preflight_hash"),
      members: item.members,
    };
    if (
      logical.has(state.logicalKey) ||
      state.logicalKey !== reservation.getString("logical_key") ||
      reservation.getString("snapshot_hash") !== $security.sha256(serialize(state))
    )
      throw new ApiError(409, "Reserved snapshot changed since staging.");
    logical.add(state.logicalKey);
    const stageReceipt = receipts.find(
      (r) =>
        r.getString("kind") === "stage" &&
        r.getString("operation_id") === stage.getString("operation_id"),
    );
    const stageAfter = stageReceipt
      ? JSON.parse(stageReceipt.getString("after_state") || "null")
      : null;
    if (
      !stageAfter?.result?.stagingIds?.includes(stage.id) ||
      stageAfter.result.revisionHash !== state.preflightHash
    )
      throw new ApiError(409, "Staging receipt does not authorize this identity.");
    const reservationReceipt = receipts.find(
      (r) =>
        r.getString("kind") === "stage" &&
        r.getString("operation_id") === reservation.getString("operation_id"),
    );
    const reservedAfter = reservationReceipt
      ? JSON.parse(reservationReceipt.getString("after_state") || "null")
      : null;
    if (
      !reservedAfter?.reservationResult?.reservations?.some(
        (x) => x.executionId === reservation.id && x.stagingId === stage.id,
      )
    )
      throw new ApiError(409, "Execution reservation lacks an audit receipt.");
    const snapshot = validatePublishedExecution({
      schemaVersion: 2,
      kind: "v2_published_execution",
      state: "published",
      programId,
      executionId: reservation.id,
      stagingId: stage.id,
      logicalKey: state.logicalKey,
      hostIdentity: state.hostIdentity,
      plannedLocalDate: state.plannedLocalDate,
      timezone: state.timezone,
      revision: 1,
      offlineSyncAuthority: "unverified",
      executionEnabled: false,
      completionEnabled: false,
      members: item.members.map((m) => ({
        contributionIdentity: m.contributionIdentity,
        componentKey: "v2-member:" + m.contributionIdentity,
        trackKey: m.trackKey,
        sourceRuleKey: m.sourceRuleKey,
        recurrenceOrdinal: m.recurrenceOrdinal,
        prescriptionVersion: m.prescriptionVersion,
        prescriptionSnapshot: m.prescriptionSnapshot,
        order: m.order,
        required: m.required,
      })),
    });
    snapshots.push({
      reservationId: reservation.id,
      executionKey: reservation.getString("execution_key"),
      snapshot,
    });
  }
  return snapshots.sort((a, b) => a.snapshot.logicalKey.localeCompare(b.snapshot.logicalKey));
};
const fingerprint = (snapshots) => $security.sha256(serialize(snapshots));
const preview = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const snapshots = entries(event.app, programId, owner);
  const exists = find(
    event.app,
    "paideuo_v2_published_executions",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  return event.json(200, {
    kind: "v2_publication_preview",
    ready: exists.length === 0,
    publicationEnabled: exists.length === 0,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    fingerprint: fingerprint(snapshots),
    count: snapshots.length,
    conflicts: exists.length ? [{ code: "already_published" }] : [],
  });
};
const publishInTransaction = (tx, programId, owner, input) => {
  const hash = $security.sha256(serialize(input));
  let result,
    replayed = false;
  owned(tx, programId, owner);
  const receipts = find(tx, "paideuo_v2_revisions", "program = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  const receipt = receipts.find((r) => r.getString("operation_id") === input.operationId);
  if (receipt) {
    if (receipt.getString("kind") !== "publish" || receipt.getString("request_hash") !== hash)
      throw new ApiError(409, "Operation ID reused with different content.");
    const previous = JSON.parse(receipt.getString("after_state") || "null");
    if (previous?.migrationPublication != null)
      throw new ApiError(
        409,
        "Migration publication cannot be replayed through ordinary publication.",
      );
    if (!previous?.publicationResult) throw new ApiError(409, "Publication receipt is incomplete.");
    result = previous.publicationResult;
    replayed = true;
    return { result, replayed };
  }
  const snapshots = entries(tx, programId, owner);
  if (fingerprint(snapshots) !== input.expectedFingerprint)
    throw new ApiError(409, "Publication snapshot changed.");
  if (
    find(tx, "paideuo_v2_published_executions", "program = {:programId} && owner = {:owner}", {
      programId,
      owner,
    }).length
  )
    throw new ApiError(409, "V2 publication has already been recorded.");
  const published = [];
  for (const entry of snapshots) {
    const record = new Record(tx.findCollectionByNameOrId("paideuo_v2_published_executions"), {
      owner,
      program: programId,
      reservation: entry.reservationId,
      logical_key: entry.snapshot.logicalKey,
      execution_key: entry.executionKey,
      snapshot_hash: $security.sha256(serialize(entry.snapshot)),
      snapshot: entry.snapshot,
      operation_id: input.operationId,
      revision: 1,
    });
    tx.save(record);
    published.push({
      publicationId: record.id,
      executionId: entry.reservationId,
      logicalKey: entry.snapshot.logicalKey,
    });
  }
  result = {
    kind: "v2_publication",
    status: "published",
    programId,
    publicationFingerprint: input.expectedFingerprint,
    publishedCount: published.length,
    published,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    v1CalendarChanged: false,
  };
  tx.save(
    new Record(tx.findCollectionByNameOrId("paideuo_v2_revisions"), {
      owner,
      program: programId,
      operation_id: input.operationId,
      request_hash: hash,
      kind: "publish",
      reason: "Publish immutable non-executable V2 workout snapshots",
      before_state: { fingerprint: input.expectedFingerprint, publishedCount: 0 },
      after_state: { publicationResult: result },
      affected_ids: published.map((x) => x.publicationId),
    }),
  );
  return { result, replayed };
};
const publish = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !["operationId", "expectedFingerprint"].includes(k)) ||
    typeof input.operationId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(input.operationId) ||
    typeof input.expectedFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.expectedFingerprint)
  )
    throw new BadRequestError("Invalid V2 publication request.");
  let outcome;
  event.app.runInTransaction((tx) => {
    outcome = publishInTransaction(tx, programId, owner, input);
  });
  const { result, replayed } = outcome;
  return event.json(replayed ? 200 : 201, { ...result, replayed });
};
module.exports = { preview, publish, entries, publishInTransaction, fingerprint };
