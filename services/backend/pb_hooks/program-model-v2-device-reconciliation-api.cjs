/* oxlint-disable import/no-commonjs */
const registry = require(__hooks + "/program-model-v2-device-registry.cjs");
const sync = require(__hooks + "/program-model-v2-device-sync-api.cjs");
const { explain } = require(__hooks + "/program-model-v2-device-reconciliation.cjs");
const { verifiedQueueAttemptIds } = require(__hooks + "/program-model-v2-receipt-parity.cjs");
const select = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const build = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const registered = registry.context(event.app, programId, owner);
  const { fingerprint } = sync.context(event.app, programId, owner);
  // Use precisely the same retrieved reports for both projections.
  const observed = sync.summary(fingerprint, registered.reports);
  const inventory = registry.projectInventory(
    programId,
    registered.declarations,
    registered.reports,
  );
  const confirmed = [...verifiedQueueAttemptIds(event.app, programId, owner)];
  const lifecycle = select(
    event.app,
    "paideuo_v2_device_lifecycle",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  ).map((row) => ({
    deviceKey: row.getString("device_key"),
    disposition: row.getString("disposition"),
    replacementDeviceKey: row.getString("replacement_device_key") || null,
  }));
  return { inventory, diagnostics: explain(inventory, observed, confirmed, lifecycle) };
};
// A reconciliation response must represent one coherent transaction. Separate
// reads can otherwise pair a declaration from one state with a report or
// server receipt from another, incorrectly hiding an unknown/offline device.
const consistent = (event) => {
  let result;
  event.app.runInTransaction((tx) => {
    result = build({ ...event, app: tx });
  });
  return result;
};
const diagnostics = (event) => event.json(200, consistent(event).diagnostics);
const snapshot = (event) => {
  const { inventory, diagnostics } = consistent(event);
  return event.json(200, {
    schemaVersion: 2,
    kind: "v2_device_reconciliation_snapshot",
    programId: inventory.programId,
    inventory,
    diagnostics,
    ready: false,
    executionEnabled: false,
    completionEnabled: false,
    enrolledDeviceSetVerified: false,
    offlineSyncAuthority: "unverified",
  });
};
module.exports = { diagnostics, snapshot };
