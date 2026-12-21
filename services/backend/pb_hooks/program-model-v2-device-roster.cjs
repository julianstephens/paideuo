/* oxlint-disable import/no-commonjs */
// Explicit owner assertions are evidence of intent, never device attestation.
const registry = require(__hooks + "/program-model-v2-device-registry.cjs");
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const hash = (x) => $security.sha256(serialize(x));
const key = (x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(x);
const hex = (x) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const rows = (db, table, programId, owner) =>
  db.findRecordsByFilter(table, "program = {:programId} && owner = {:owner}", "id", 0, 0, {
    programId,
    owner,
  });
const flags = () => ({
  ready: false,
  installationVerified: false,
  enrolledDeviceSetVerified: false,
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
});
const order = (items) => items.sort((a, b) => a[0].localeCompare(b[0]));
const snapshot = (db, programId, owner) => {
  const { declarations, reports } = registry.context(db, programId, owner);
  const credentials = rows(db, "paideuo_v2_device_credentials", programId, owner);
  const lifecycle = rows(db, "paideuo_v2_device_lifecycle", programId, owner);
  const published = rows(db, "paideuo_v2_published_executions", programId, owner);
  const declared = declarations.map((r) => r.getString("device_key")).sort();
  if (new Set(declared).size !== declared.length || declared.some((k) => !key(k)))
    throw new ApiError(409, "Invalid device declarations require reconciliation.");
  const known = new Set(declared);
  const observed = new Set(
    [...reports, ...credentials, ...lifecycle].map((r) => r.getString("device_key")),
  );
  for (const row of lifecycle) {
    const replacement = row.getString("replacement_device_key");
    if (replacement) observed.add(replacement);
  }
  const unknown = [...observed].filter((k) => !known.has(k)).sort();
  const credentialKeys = credentials.map((r) => r.getString("device_key"));
  const digests = credentials.map((r) => r.getString("credential_hash"));
  const ambiguousCredentials =
    new Set(credentialKeys).size !== credentialKeys.length ||
    new Set(digests).size !== digests.length ||
    digests.some((d) => !hex(d));
  const blockers = [];
  if (!declared.length) blockers.push("no_declared_devices");
  if (unknown.length) blockers.push("undeclared_device_evidence");
  if (ambiguousCredentials) blockers.push("ambiguous_credentials");
  // Include historical/terminal devices rather than treating loss/replacement
  // as retirement. All observed evidence changes invalidate an assertion.
  const rosterHash = hash({
    owner,
    programId,
    declarations: order(
      declarations.map((r) => [r.id, r.getString("device_key"), r.getString("request_hash")]),
    ),
    reports: order(
      reports.map((r) => [r.id, r.getString("device_key"), r.getString("request_hash")]),
    ),
    credentials: order(
      credentials.map((r) => [r.id, r.getString("device_key"), r.getString("credential_hash")]),
    ),
    lifecycle: order(
      lifecycle.map((r) => [
        r.id,
        r.getString("device_key"),
        r.getString("request_hash"),
        r.getString("disposition"),
        r.getString("replacement_device_key"),
      ]),
    ),
    published: order(
      published.map((r) => [
        r.id,
        r.getString("snapshot_hash"),
        r.getString("reservation"),
        r.getString("revision"),
      ]),
    ),
  });
  return { rosterHash, deviceKeys: declared, unknownDeviceKeys: unknown, blockers };
};
const assertions = (db, programId, owner) =>
  rows(db, "paideuo_v2_device_roster_assertions", programId, owner);
const preview = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  let data;
  event.app.runInTransaction((tx) => {
    const state = snapshot(tx, programId, owner);
    const records = assertions(tx, programId, owner);
    data = {
      schemaVersion: 2,
      kind: "v2_device_roster_preview",
      programId,
      ...state,
      currentAssertionCount: state.blockers.length
        ? 0
        : records.filter((r) => r.getString("roster_hash") === state.rosterHash).length,
      historicalAssertionCount: records.length,
      ...flags(),
    };
  });
  return event.json(200, data);
};
const validate = (input) => {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (k) =>
        ![
          "schemaVersion",
          "kind",
          "operationId",
          "rosterHash",
          "deviceKeys",
          "assertComplete",
        ].includes(k),
    ) ||
    input.schemaVersion !== 2 ||
    input.kind !== "v2_device_roster_assertion" ||
    !key(input.operationId) ||
    !hex(input.rosterHash) ||
    input.assertComplete !== true ||
    !Array.isArray(input.deviceKeys) ||
    !input.deviceKeys.length ||
    input.deviceKeys.length > 1000 ||
    input.deviceKeys.some((k) => !key(k)) ||
    new Set(input.deviceKeys).size !== input.deviceKeys.length
  )
    throw new BadRequestError("Invalid explicit V2 roster assertion.");
};
const receipt = (record, programId, state, replayed) => ({
  schemaVersion: 2,
  kind: "v2_device_roster_assertion_receipt",
  programId,
  assertionId: record.id,
  operationId: record.getString("operation_id"),
  rosterHash: record.getString("roster_hash"),
  ownerAssertedComplete: true,
  current: record.getString("roster_hash") === state.rosterHash && !state.blockers.length,
  replayed,
  ...flags(),
});
const assertRoster = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  validate(input);
  const normalized = { ...input, deviceKeys: input.deviceKeys.slice().sort() };
  const requestHash = hash(normalized);
  let data,
    status = 201;
  event.app.runInTransaction((tx) => {
    const state = snapshot(tx, programId, owner);
    const existing = assertions(tx, programId, owner).find(
      (row) => row.getString("operation_id") === input.operationId,
    );
    if (existing) {
      if (existing.getString("request_hash") !== requestHash)
        throw new ApiError(409, "Roster operation reused with different evidence.");
      data = receipt(existing, programId, state, true);
      status = 200;
      return;
    }
    if (
      state.blockers.length ||
      state.rosterHash !== input.rosterHash ||
      serialize(state.deviceKeys) !== serialize(normalized.deviceKeys)
    )
      throw new ApiError(409, "Roster changed or has unresolved device identities.");
    const record = new Record(tx.findCollectionByNameOrId("paideuo_v2_device_roster_assertions"), {
      owner,
      program: programId,
      operation_id: input.operationId,
      roster_hash: state.rosterHash,
      request_hash: requestHash,
      device_keys: normalized.deviceKeys,
    });
    tx.save(record);
    data = receipt(record, programId, state, false);
  });
  return event.json(status, data);
};
module.exports = { preview, assertRoster };
