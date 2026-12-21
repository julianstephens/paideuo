/* oxlint-disable import/no-commonjs */
const table = "paideuo_v2_cutover_authority";
const read = (db, programId) =>
  db.findRecordsByFilter(table, "program = {:programId}", "id", 0, 0, { programId });
const marker = (db, programId) => {
  const rows = read(db, programId);
  if (rows.length > 1) throw new ApiError(409, "V2 cutover authority requires reconciliation.");
  return rows[0] ?? null;
};
const sha = (value) => /^[a-f0-9]{64}$/.test(value);
// The immutable publication receipt and owner still have to agree with the
// separately persisted authority. A damaged marker never falls back to V1.
const verify = (db, programId, owner, authority, plan) => {
  const receipts = db.findRecordsByFilter(
    "paideuo_v2_revisions",
    "program = {:programId} && owner = {:owner} && kind = 'publish'",
    "id",
    0,
    0,
    { programId, owner },
  );
  const after =
    receipts.length === 1 ? JSON.parse(receipts[0].getString("after_state") || "null") : null;
  const history = db.findRecordsByFilter(
    "paideuo_v2_legacy_history",
    "program = {:programId} && owner = {:owner}",
    "id",
    0,
    0,
    { programId, owner },
  );
  if (
    authority.getString("owner") !== owner ||
    !sha(authority.getString("semantic_hash")) ||
    !sha(authority.getString("publication_fingerprint")) ||
    !after?.migrationPublication ||
    after.publicationResult?.publicationFingerprint !==
      authority.getString("publication_fingerprint") ||
    plan.items.length !== authority.getInt("published_count") ||
    history.length !== authority.getInt("legacy_count")
  )
    throw new ApiError(409, "V2 cutover authority requires reconciliation.");
};
module.exports = { marker, verify };
