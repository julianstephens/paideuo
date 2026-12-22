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

const inspectPublication = (db, programId, owner, initial) => {
  if (!programId || !owner) throw new NotFoundError("Program not found.");
  const programs = read(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (programs.length !== 1) throw new NotFoundError("Program not found.");
  if (!["draft", "active"].includes(programs[0].getString("status"))) fail();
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
  const publications = scoped("paideuo_v2_published_executions");
  const reservations = scoped("paideuo_v2_execution_reservations");
  const stages = scoped("paideuo_v2_execution_staging");
  const receipts = revisions.filter((row) => row.getString("kind") === "publish");
  if (
    receipts.length !== 1 ||
    !publications.length ||
    publications.length !== reservations.length ||
    publications.length !== stages.length ||
    new Set(reservations.map((row) => row.id)).size !== reservations.length ||
    new Set(stages.map((row) => row.id)).size !== stages.length ||
    new Set(reservations.map((row) => row.getString("staging"))).size !== stages.length ||
    publications.some((row) => row.getInt("revision") !== 1)
  )
    fail();
  const receipt = receipts[0];
  const operationId = receipt.getString("operation_id");
  if (
    !receipt.id ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(operationId) ||
    operationId.startsWith("pmv2-seal-") ||
    revisions.filter((row) => row.getString("operation_id") === operationId).length !== 1
  )
    fail();
  // Reuse the production consumer, including its complete snapshot,
  // reservation, staging and publication fingerprint checks.
  const plan = inventory(db, programId, owner);
  let after, before, affected;
  try {
    after = JSON.parse(receipt.getString("after_state"));
    before = JSON.parse(receipt.getString("before_state"));
    affected = JSON.parse(receipt.getString("affected_ids"));
  } catch {
    fail();
  }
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
    programStatus: programs[0].getString("status"),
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
const inspectSelected = (db, programId, owner) => inspectPublication(db, programId, owner, false);
module.exports = { inspect, inspectInitial, inspectSelected };
