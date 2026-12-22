/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const { verifyMigrationPublication } = require("./program-model-v2-legacy-publication-seal.cjs");
const validHash = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const assert = (ok) => {
  if (!ok) throw Error("Migration observation seal mismatch.");
};
const json = (row, key) => JSON.parse(row.getString(key));
const byId = (a, b) => a.id.localeCompare(b.id);

// This verifies a scoped, reviewed candidate for device evidence collection,
// not an authorization to execute, complete, or switch the legacy calendar.
// The stopped-copy semantic audit remains a separate prerequisite.
const verifyObservation = (db, programId, owner, schedules, reviewed, hash) => {
  assert(validHash(reviewed.publicationHash) && validHash(reviewed.historyHash));
  const query = (table, filter, params) =>
    db.findRecordsByFilter(table, filter, "id", 0, 0, params);
  const scoped = (table) => {
    const records = query("paideuo_v2_" + table, "program = {:programId}", { programId });
    assert(records.every((r) => r.getString("owner") === owner));
    return records;
  };
  assert(schedules.length === 1);
  const stages = scoped("execution_staging"),
    reservations = scoped("execution_reservations"),
    publications = scoped("published_executions"),
    revisions = scoped("revisions"),
    receipts = revisions.filter((r) => r.getString("kind") === "publish");
  assert(receipts.length === 1);
  const report = verifyMigrationPublication(
    { stages, reservations, revisions, publications, publishReceipt: receipts[0] },
    hash,
  );
  assert(report.migrationPublicationHash === reviewed.publicationHash);
  const marker = json(receipts[0], "after_state").migrationPublication;
  const claims = scoped("legacy_execution_identities"),
    archives = scoped("legacy_occurrence_evidence");
  const history = scoped("legacy_history")
    .map((row) => ({
      id: row.id,
      owner: row.getString("owner"),
      program: row.getString("program"),
      claim: row.getString("claim"),
      ledger_hash: row.getString("ledger_hash"),
      publication_hash: row.getString("publication_hash"),
      payload_hash: row.getString("payload_hash"),
      payload: json(row, "payload"),
    }))
    .sort(byId);
  assert(
    hash({ publicationHash: reviewed.publicationHash, records: history }) === reviewed.historyHash,
  );
  const claimBodies = claims.map((r) => json(r, "payload")).sort(byId);
  assert(hash(claimBodies) === marker.identityClaimHash);
  const publishedIds = new Set(publications.map((r) => r.getString("reservation")));
  const historyIds = new Set(history.map((r) => r.claim));
  const archiveById = new Map(archives.map((r) => [r.id, r]));
  const scheduleId = schedules[0].id;
  const live = query("paideuo_scheduled_sessions", "schedule = {:scheduleId}", { scheduleId });
  const liveById = new Map(live.map((r) => [r.id, r]));
  assert(
    claims.length > 0 &&
      claims.length === archives.length &&
      claims.length === live.length &&
      publishedIds.size + historyIds.size === claims.length &&
      historyIds.size === history.length,
  );
  for (const h of history) {
    assert(
      h.id === h.claim &&
        h.ledger_hash === marker.ledgerHash &&
        h.publication_hash === reviewed.publicationHash &&
        h.payload_hash === hash(h.payload) &&
        h.payload.executionId === h.claim &&
        h.payload.executionEnabled === false &&
        h.payload.completionEnabled === false &&
        h.payload.offlineSyncAuthority === "unverified",
    );
  }
  for (const claim of claims) {
    const body = json(claim, "payload"),
      archive = archiveById.get(claim.getString("archive"));
    const source = archive && json(archive, "payload").source.row;
    const row = liveById.get(claim.id);
    assert(
      row &&
        source &&
        body.id === claim.id &&
        claim.getString("legacy_session") === claim.id &&
        claim.getString("ledger_hash") === marker.ledgerHash &&
        archive.getString("ledger_hash") === marker.ledgerHash &&
        archive.getString("legacy_session_id") === claim.id &&
        source.id === claim.id &&
        body.sourceHash === claim.getString("source_hash") &&
        body.sourceHash === hash(source) &&
        body.disposition === claim.getString("disposition") &&
        publishedIds.has(claim.id) !== historyIds.has(claim.id),
    );
    // Refuse evidence collection once the legacy schedule has diverged
    // from the reviewed dated snapshot, even though this is not a full audit.
    for (const key of [
      "schedule",
      "source_prescription_id",
      "original_date",
      "program_date",
      "scheduled_date",
      "status",
    ])
      assert(row.getString(key) === source[key]);
    for (const key of [
      "deleted",
      "manually_moved",
      "manually_edited",
      "source_removal_acknowledged",
    ])
      assert(Number(row.getBool(key)) === source[key]);
    assert(row.getInt("slot_position") === source.slot_position);
    for (const key of ["source_attribution", "prescription_snapshot"])
      assert(serialize(json(row, key)) === serialize(JSON.parse(source[key])));
  }
  assert(scoped("execution_results").length === 0);
};

const requireMigrationObservation = (db, programId, owner, schedules, defaultMessage) => {
  const publicationHash =
    typeof $os === "undefined" ? "" : $os.getenv("PAIDEUO_PMV2_OBSERVATION_PUBLICATION_HASH");
  const historyHash =
    typeof $os === "undefined" ? "" : $os.getenv("PAIDEUO_PMV2_OBSERVATION_HISTORY_HASH");
  if (!publicationHash && !historyHash) throw new ApiError(409, defaultMessage);
  try {
    verifyObservation(db, programId, owner, schedules, { publicationHash, historyHash }, (x) =>
      $security.sha256(serialize(x)),
    );
  } catch {
    throw new ApiError(409, "Migration observation requires a reviewed, unchanged candidate.");
  }
};
module.exports = { verifyObservation, requireMigrationObservation };
