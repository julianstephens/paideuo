/* oxlint-disable import/no-commonjs */
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const select = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const hash = (value) => $security.sha256(serialize(value));
const key = (x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(x);
const context = (db, programId, owner) => {
  const params = { programId, owner };
  if (!select(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", params).length)
    throw new NotFoundError("Program not found.");
  const schedules = select(db, "paideuo_program_schedules", "program = {:programId}", {
    programId,
  });
  if (schedules.length)
    require(__hooks + "/program-model-v2-migration-observation.cjs").requireMigrationObservation(
      db,
      programId,
      owner,
      schedules,
      "V1 schedule blocks V2 device declarations.",
    );
  if (
    !select(
      db,
      "paideuo_v2_published_executions",
      "program = {:programId} && owner = {:owner}",
      params,
    ).length
  )
    throw new ApiError(409, "V2 publication is required before declaring devices.");
  return {
    declarations: select(
      db,
      "paideuo_v2_device_registry",
      "program = {:programId} && owner = {:owner}",
      params,
    ),
    reports: select(
      db,
      "paideuo_v2_device_sync_reports",
      "program = {:programId} && owner = {:owner}",
      params,
    ),
  };
};
const validate = (input) => {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (k) => !["schemaVersion", "kind", "deviceKey", "operationId", "label"].includes(k),
    ) ||
    input.schemaVersion !== 2 ||
    input.kind !== "v2_device_declaration" ||
    !key(input.deviceKey) ||
    !key(input.operationId) ||
    (input.label !== undefined && (typeof input.label !== "string" || input.label.length > 120))
  )
    throw new BadRequestError("Invalid V2 device declaration.");
};
const declaration = (row, programId, replayed) => ({
  schemaVersion: 2,
  kind: "v2_device_declaration_receipt",
  programId,
  deviceKey: row.getString("device_key"),
  operationId: row.getString("operation_id"),
  declarationId: row.id,
  replayed,
  verified: false,
  canExecute: false,
  enrolledDeviceSetVerified: false,
  offlineSyncAuthority: "unverified",
});
const declare = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id,
    input = event.requestInfo().body;
  validate(input);
  let receipt,
    status = 201;
  event.app.runInTransaction((tx) => {
    const { declarations } = context(tx, programId, owner);
    const requestHash = hash(input);
    const byOp = declarations.find((r) => r.getString("operation_id") === input.operationId);
    if (byOp) {
      if (
        byOp.getString("request_hash") !== requestHash ||
        byOp.getString("device_key") !== input.deviceKey
      )
        throw new ApiError(409, "Device operation ID reused with different identity.");
      receipt = declaration(byOp, programId, true);
      status = 200;
      return;
    }
    if (declarations.some((r) => r.getString("device_key") === input.deviceKey))
      throw new ApiError(409, "Device key already declared with a different operation.");
    const row = new Record(tx.findCollectionByNameOrId("paideuo_v2_device_registry"), {
      owner,
      program: programId,
      device_key: input.deviceKey,
      operation_id: input.operationId,
      request_hash: requestHash,
      label: input.label || "",
    });
    tx.save(row);
    receipt = declaration(row, programId, false);
  });
  return event.json(status, receipt);
};
// Share the same projection between standalone reads and the combined
// reconciliation response so counts and device identities cannot drift.
const projectInventory = (programId, declarations, reports) => {
  const latest = new Map();
  for (const row of reports) {
    const deviceKey = row.getString("device_key");
    const current = latest.get(deviceKey);
    if (!current || row.getInt("sequence") > current.getInt("sequence")) latest.set(deviceKey, row);
  }
  const declaredKeys = declarations.map((row) => row.getString("device_key"));
  if (new Set(declaredKeys).size !== declaredKeys.length)
    throw new ApiError(409, "Duplicate device declarations require reconciliation.");
  const devices = declarations
    .map((row) => {
      const observed = latest.get(row.getString("device_key"));
      return {
        deviceKey: row.getString("device_key"),
        label: row.getString("label"),
        declarationId: row.id,
        reported: !!observed,
        lastReportedSequence: observed ? observed.getInt("sequence") : null,
        // A reported queue may be stale or dishonest; it never proves device completeness.
        verified: false,
        canExecute: false,
      };
    })
    .sort((a, b) => a.deviceKey.localeCompare(b.deviceKey));
  const declared = new Set(devices.map((x) => x.deviceKey));
  const unknownReportKeys = [...latest.keys()].filter((x) => !declared.has(x)).sort();
  return {
    schemaVersion: 2,
    kind: "v2_provisional_device_inventory",
    programId,
    declaredDeviceCount: devices.length,
    unreportedDeclaredDeviceCount: devices.filter((x) => !x.reported).length,
    unknownReportKeys,
    devices,
    ready: false,
    enrolledDeviceSetVerified: false,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
  };
};
const list = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const { declarations, reports } = context(event.app, programId, owner);
  return event.json(200, projectInventory(programId, declarations, reports));
};
module.exports = { declare, list, context, projectInventory };
