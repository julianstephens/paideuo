/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { marker, verify } = require("./program-model-v2-cutover.cjs");
const record = (fields) => ({
  getString: (k) => String(fields[k] ?? ""),
  getInt: (k) => Number(fields[k] ?? 0),
});
test("persisted migration authority is exact-owner and tied to the original publication and partition", () => {
  global.ApiError = class extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  };
  const authority = record({
    owner: "athlete",
    publication_fingerprint: "a".repeat(64),
    semantic_hash: "b".repeat(64),
    published_count: 1,
    legacy_count: 1,
  });
  const publication = record({
    after_state: JSON.stringify({
      migrationPublication: {},
      publicationResult: { publicationFingerprint: "a".repeat(64) },
    }),
  });
  const rows = {
    paideuo_v2_cutover_authority: [authority],
    paideuo_v2_revisions: [publication],
    paideuo_v2_legacy_history: [{}],
  };
  const db = { findRecordsByFilter: (table) => rows[table] };
  assert.equal(marker(db, "program"), authority);
  assert.doesNotThrow(() => verify(db, "program", "athlete", authority, { items: [{}] }));
  assert.throws(
    () => verify(db, "program", "foreign", authority, { items: [{}] }),
    /reconciliation/,
  );
  assert.throws(() => verify(db, "program", "athlete", authority, { items: [] }), /reconciliation/);
  rows.paideuo_v2_legacy_history = [];
  assert.throws(
    () => verify(db, "program", "athlete", authority, { items: [{}] }),
    /reconciliation/,
  );
  rows.paideuo_v2_cutover_authority = [authority, authority];
  assert.throws(() => marker(db, "program"), /reconciliation/);
  delete global.ApiError;
});
