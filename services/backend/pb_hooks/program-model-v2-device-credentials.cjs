/* oxlint-disable import/no-commonjs */
// This protocol observes possession of a copyable high-entropy credential.
// It cannot attest physical hardware or completeness of the enrolled device set.
const registry = require(__hooks + "/program-model-v2-device-registry.cjs");
const { accountRows } = require(__hooks + "/program-model-v2-device-account.cjs");
const select = (db, table, programId, owner) =>
  db.findRecordsByFilter(table, "program = {:programId} && owner = {:owner}", "id", 0, 0, {
    programId,
    owner,
  });
const key = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(value);
const hex = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const valid = (input, kind, fields) => {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !["schemaVersion", "kind", ...fields].includes(k)) ||
    input.schemaVersion !== 2 ||
    input.kind !== kind ||
    !key(input.deviceKey)
  )
    throw new BadRequestError("Invalid V2 installation credential payload.");
};
const receipt = (programId, deviceKey, observed, replayed) => ({
  schemaVersion: 2,
  kind: "v2_installation_credential_observation",
  programId,
  deviceKey,
  credentialObserved: observed,
  replayed,
  // Observing a copyable credential does not prove hardware ownership,
  // that there are no missing offline devices, or that execution is safe.
  installationVerified: false,
  enrolledDeviceSetVerified: false,
  canExecute: false,
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
});
const owned = (db, programId, owner, deviceKey) => {
  const { declarations } = registry.context(db, programId, owner);
  if (!declarations.some((r) => r.getString("device_key") === deviceKey))
    throw new ApiError(409, "Device must be declared before credential enrollment.");
  const lifecycle = accountRows(db, "paideuo_v2_device_lifecycle", owner);
  if (lifecycle.some((r) => r.getString("device_key") === deviceKey))
    throw new ApiError(409, "Lost or replaced device credential cannot be activated.");
};
const enroll = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  valid(input, "v2_installation_credential_enrollment", [
    "deviceKey",
    "operationId",
    "credentialHash",
  ]);
  if (!key(input.operationId) || !hex(input.credentialHash))
    throw new BadRequestError("Invalid installation credential enrollment.");
  let data,
    status = 201;
  event.app.runInTransaction((tx) => {
    owned(tx, programId, owner, input.deviceKey);
    const credentials = select(tx, "paideuo_v2_device_credentials", programId, owner);
    if (
      accountRows(tx, "paideuo_v2_device_credentials", owner).some(
        (r) =>
          r.getString("device_key") !== input.deviceKey &&
          r.getString("credential_hash") === input.credentialHash,
      )
    )
      throw new ApiError(409, "Credential digest already belongs to another declared device.");
    const op = credentials.find((r) => r.getString("operation_id") === input.operationId);
    if (op) {
      if (
        op.getString("device_key") !== input.deviceKey ||
        op.getString("credential_hash") !== input.credentialHash
      )
        throw new ApiError(409, "Credential enrollment operation reused with different evidence.");
      data = receipt(programId, input.deviceKey, false, true);
      status = 200;
      return;
    }
    if (credentials.some((r) => r.getString("device_key") === input.deviceKey))
      throw new ApiError(
        409,
        "Device credential already enrolled; replacement requires reconciliation.",
      );
    tx.save(
      new Record(tx.findCollectionByNameOrId("paideuo_v2_device_credentials"), {
        owner,
        program: programId,
        device_key: input.deviceKey,
        operation_id: input.operationId,
        credential_hash: input.credentialHash,
      }),
    );
    data = receipt(programId, input.deviceKey, false, false);
  });
  return event.json(status, data);
};
const prove = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  valid(input, "v2_installation_credential_proof", ["deviceKey", "credential"]);
  if (!hex(input.credential)) throw new BadRequestError("Invalid installation credential proof.");
  let data;
  event.app.runInTransaction((tx) => {
    owned(tx, programId, owner, input.deviceKey);
    const credentials = select(tx, "paideuo_v2_device_credentials", programId, owner);
    const records = credentials.filter((r) => r.getString("device_key") === input.deviceKey);
    if (
      records.length !== 1 ||
      records[0].getString("credential_hash") !== $security.sha256(input.credential)
    )
      throw new ApiError(403, "Installation credential proof was not accepted.");
    if (
      accountRows(tx, "paideuo_v2_device_credentials", owner).some(
        (r) =>
          r.getString("device_key") !== input.deviceKey &&
          r.getString("credential_hash") === records[0].getString("credential_hash"),
      )
    )
      throw new ApiError(409, "Shared credential digest requires reconciliation.");
    data = receipt(programId, input.deviceKey, true, false);
  });
  return event.json(200, data);
};
module.exports = { enroll, prove };
