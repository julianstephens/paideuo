/* oxlint-disable import/no-commonjs */
const registry = require(__hooks + "/program-model-v2-device-registry.cjs");
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const { validate, project } = require(__hooks + "/program-model-v2-device-lifecycle-contract.cjs");
const hash = (x) => $security.sha256(serialize(x));
const rows = (db, programId, owner) =>
  db.findRecordsByFilter(
    "paideuo_v2_device_lifecycle",
    "program = {:programId} && owner = {:owner}",
    "created",
    0,
    0,
    { programId, owner },
  );
const render = (row, programId, replayed) => ({
  schemaVersion: 2,
  kind: "v2_device_lifecycle_receipt",
  programId,
  deviceKey: row.getString("device_key"),
  operationId: row.getString("operation_id"),
  disposition: row.getString("disposition"),
  replacementDeviceKey: row.getString("replacement_device_key") || null,
  lifecycleId: row.id,
  replayed,
  offlineEvidenceResolved: false,
  safeToRetire: false,
  enrolledDeviceSetVerified: false,
  offlineSyncAuthority: "unverified",
});
const declare = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  try {
    validate(input);
  } catch {
    throw new BadRequestError("Invalid V2 device lifecycle declaration.");
  }
  let response,
    status = 201;
  event.app.runInTransaction((tx) => {
    const inventory = registry.context(tx, programId, owner);
    const known = new Set(inventory.declarations.map((r) => r.getString("device_key")));
    if (!known.has(input.deviceKey))
      throw new ApiError(409, "Only declared devices may have lifecycle events.");
    if (input.disposition === "replaced" && !known.has(input.replacementDeviceKey))
      throw new ApiError(409, "Replacement device must be independently declared.");
    const existing = rows(tx, programId, owner);
    const requestHash = hash(input);
    const byOperation = existing.find((r) => r.getString("operation_id") === input.operationId);
    if (byOperation) {
      if (byOperation.getString("request_hash") !== requestHash)
        throw new ApiError(409, "Lifecycle operation reused with different evidence.");
      response = render(byOperation, programId, true);
      status = 200;
      return;
    }
    if (existing.some((r) => r.getString("device_key") === input.deviceKey))
      throw new ApiError(409, "Device already has a terminal lifecycle declaration.");
    const record = new Record(tx.findCollectionByNameOrId("paideuo_v2_device_lifecycle"), {
      owner,
      program: programId,
      device_key: input.deviceKey,
      operation_id: input.operationId,
      request_hash: requestHash,
      disposition: input.disposition,
      replacement_device_key: input.replacementDeviceKey || "",
    });
    tx.save(record);
    response = render(record, programId, false);
  });
  return event.json(status, response);
};
const list = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const inventory = registry.context(event.app, programId, owner);
  const declarations = inventory.declarations.map((r) => r.getString("device_key"));
  const reports = inventory.reports.map((r) => r.getString("device_key"));
  const events = rows(event.app, programId, owner).map((r) => ({
    deviceKey: r.getString("device_key"),
    disposition: r.getString("disposition"),
    replacementDeviceKey: r.getString("replacement_device_key") || null,
  }));
  return event.json(200, {
    schemaVersion: 2,
    kind: "v2_device_lifecycle_inventory",
    programId,
    events: project(declarations, events, reports),
    ready: false,
    offlineEvidenceResolved: false,
    safeToRetire: false,
    enrolledDeviceSetVerified: false,
    offlineSyncAuthority: "unverified",
  });
};
module.exports = { declare, list };
