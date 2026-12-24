/* oxlint-disable import/no-commonjs */
// Initial native activation preflight. Call inside a transaction with an
// authenticated owner. Neither a successful inspection nor a publication
// receipt grants runtime authority. No writes and no environment opt-in.
const { serialize } = require("./program-model-v2-domain.cjs");
const { inventory } = require("./program-model-v2-published-consumer.cjs");
const read = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const fail = () => {
  throw new ApiError(409, "Native V2 activation requires reconciliation.");
};
const same = (a, b) => serialize(a) === serialize(b);
const sha = (value) => $security.sha256(serialize(value));

const inspectPublication = (db, programId, owner, initial, activationReceipt) => {
  if (!programId || !owner) throw new NotFoundError("Program not found.");
  const programs = read(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (programs.length !== 1) throw new NotFoundError("Program not found.");
  // The genesis basis includes the status at selection. On a completed
  // program reconstruct only that historical field from the immutable
  // activation receipt; validateStored still verifies the complete basis hash.
  let programStatus = programs[0].getString("status");
  if (!initial && programStatus === "completed") {
    try {
      programStatus = JSON.parse(activationReceipt.getString("basis")).programStatus;
    } catch {
      fail();
    }
  }
  if (!["draft", "active"].includes(programStatus)) fail();
  const rows = (table) => read(db, table, "program = {:programId}", { programId });
  // Inspect the entire program, not just rows already scoped to the caller.
  // A malformed foreign-owner row or uncertain storage must not look empty.
  for (const table of [
    "paideuo_program_schedules",
    "paideuo_v2_cutover_authority",
    "paideuo_v2_legacy_execution_identities",
    "paideuo_v2_legacy_history",
  ]) {
    if (rows(table).length) fail();
  }
  if (initial && rows("paideuo_v2_execution_results").length) fail();
  const scoped = (table) => {
    const result = rows(table);
    if (
      result.some(
        (row) => row.getString("owner") !== owner || row.getString("program") !== programId,
      )
    )
      fail();
    return result;
  };
  const revisions = scoped("paideuo_v2_revisions");
  const allPublications = scoped("paideuo_v2_published_executions");
  const allReservations = scoped("paideuo_v2_execution_reservations");
  const allStages = scoped("paideuo_v2_execution_staging");
  const receipts = revisions.filter((row) => row.getString("kind") === "publish");
  if (receipts.length !== 1) fail();
  const receipt = receipts[0];
  let after, before, affected;
  try {
    after = JSON.parse(receipt.getString("after_state"));
    before = JSON.parse(receipt.getString("before_state"));
    affected = JSON.parse(receipt.getString("affected_ids"));
  } catch {
    fail();
  }
  const selectedIds = after?.publicationResult?.published?.map((item) => item.publicationId);
  if (
    !Array.isArray(selectedIds) ||
    !selectedIds.length ||
    new Set(selectedIds).size !== selectedIds.length
  )
    fail();
  const selected = new Set(selectedIds);
  const allPublishedReservations = new Set(
    allPublications.map((row) => row.getString("reservation")),
  );
  const allReservationStages = new Set(allReservations.map((row) => row.getString("staging")));
  if (
    allReservations.length !== allStages.length ||
    allReservations.some(
      (row) =>
        !allPublishedReservations.has(row.id) ||
        !allStages.some((stage) => stage.id === row.getString("staging")),
    ) ||
    allStages.some((stage) => !allReservationStages.has(stage.id))
  )
    fail();
  const publications = allPublications.filter((row) => selected.has(row.id));
  const reservationIds = new Set(publications.map((row) => row.getString("reservation")));
  const reservations = allReservations.filter((row) => reservationIds.has(row.id));
  const stagingIds = new Set(reservations.map((row) => row.getString("staging")));
  const stages = allStages.filter((row) => stagingIds.has(row.id));
  if (
    publications.length !== selectedIds.length ||
    publications.length !== reservations.length ||
    publications.length !== stages.length ||
    new Set(reservations.map((row) => row.id)).size !== reservations.length ||
    new Set(stages.map((row) => row.id)).size !== stages.length ||
    new Set(reservations.map((row) => row.getString("staging"))).size !== stages.length ||
    publications.some((row) => row.getInt("revision") !== 1)
  )
    fail();
  const operationId = receipt.getString("operation_id");
  if (
    !receipt.id ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(operationId) ||
    operationId.startsWith("pmv2-seal-") ||
    revisions.filter((row) => row.getString("operation_id") === operationId).length !== 1
  )
    fail();
  // Reuse the production consumer for the immutable initial publication only.
  const plan = inventory(db, programId, owner, {
    publicationIds: selectedIds,
    publicationReceiptId: receipt.id,
  });
  const result = after?.publicationResult;
  const fingerprint = result?.publicationFingerprint;
  if (
    after?.migrationPublication != null ||
    result?.kind !== "v2_publication" ||
    result.status !== "published" ||
    result.programId !== programId ||
    result.executionEnabled !== false ||
    result.completionEnabled !== false ||
    result.offlineSyncAuthority !== "unverified" ||
    result.v1CalendarChanged !== false ||
    !/^[a-f0-9]{64}$/.test(fingerprint ?? "") ||
    !same(before, { fingerprint, publishedCount: 0 }) ||
    receipt.getString("request_hash") !== sha({ operationId, expectedFingerprint: fingerprint })
  )
    fail();
  const ordered = publications
    .map((row) => ({
      publicationId: row.id,
      executionId: row.getString("reservation"),
      logicalKey: row.getString("logical_key"),
    }))
    .sort((a, b) => a.logicalKey.localeCompare(b.logicalKey));
  if (
    publications.some((row) => row.getString("operation_id") !== operationId) ||
    new Set(ordered.map((row) => row.publicationId)).size !== ordered.length ||
    ordered.length !== plan.items.length ||
    result.publishedCount !== ordered.length ||
    !same(result.published, ordered) ||
    !same(
      affected,
      ordered.map((row) => row.publicationId),
    )
  )
    fail();

  const canonicalStage = revisions.find(
    (row) =>
      row.getString("kind") === "stage" &&
      JSON.parse(row.getString("after_state") || "null")?.phasePublication?.canonicalDraft,
  );
  if (canonicalStage) {
    const anchors = scoped("paideuo_v2_schedule_anchors");
    if (anchors.length !== 1) fail();
    const structure = require("./program-model-v2-draft-authoring.cjs").published(
      db,
      programId,
      owner,
      JSON.parse(canonicalStage.getString("after_state")).phasePublication,
      require("./program-model-v2-anchor.cjs").publicAnchor(anchors[0]),
    );
    require("./program-model-v2-published-workspace.cjs").build(
      structure.model,
      structure.anchor,
      plan,
      1,
    );
  }
  // This proof identifies the immutable first publication only. A later
  // authority commit must re-inspect in its write transaction and compare it.
  const proof = {
    kind: "v2_native_activation_basis",
    schemaVersion: 1,
    programId,
    ownerId: owner,
    receiptId: receipt.id,
    publicationFingerprint: fingerprint,
    publishedCount: ordered.length,
    programStatus,
    publicationOperationId: operationId,
    executions: ordered.map((row) => ({
      ...row,
      snapshotHash: plan.seals.find((seal) => seal.executionId === row.executionId).snapshotHash,
    })),
  };
  const basis = {
    ...proof,
    basisHash: sha(proof),
    activationEnabled: false,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
  };
  return { basis, plan };
};
const inspectInitial = (db, programId, owner) => inspectPublication(db, programId, owner, true);
const inspect = (db, programId, owner) => inspectInitial(db, programId, owner).basis;
// Only the verified selected-authority reader may use this path. Results no
// longer mean an initial activation is eligible; they must be audited separately.
const inspectSelected = (db, programId, owner, activationReceipt) =>
  inspectPublication(db, programId, owner, false, activationReceipt);
module.exports = { inspect, inspectInitial, inspectSelected };
