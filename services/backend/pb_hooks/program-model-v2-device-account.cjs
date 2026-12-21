/* oxlint-disable import/no-commonjs */
// Account-wide correlation of already observed identities, not enrollment proof.
const accountRows = (db, table, owner) =>
  db.findRecordsByFilter(table, "owner = {:owner}", "id", 0, 0, { owner });
const key = (x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(x);
const read = (event) => {
  const owner = event.auth.id;
  let data;
  event.app.runInTransaction((tx) => {
    const programs = new Set(accountRows(tx, "paideuo_programs", owner).map((r) => r.id));
    const seen = new Map();
    let unresolvedRecordCount = 0;
    const get = (deviceKey, programId) => {
      const identity = JSON.stringify([deviceKey, programId]);
      if (!seen.has(identity))
        seen.set(identity, {
          deviceKey,
          programId,
          declarationCount: 0,
          credentialCount: 0,
          reportCount: 0,
          lifecycle: [],
          replacementReferenceCount: 0,
        });
      return seen.get(identity);
    };
    const tables = [
      ["paideuo_v2_device_registry", "declarationCount"],
      ["paideuo_v2_device_credentials", "credentialCount"],
      ["paideuo_v2_device_sync_reports", "reportCount"],
      ["paideuo_v2_device_lifecycle", "lifecycle"],
    ];
    for (const [table, field] of tables) {
      for (const row of accountRows(tx, table, owner)) {
        const programId = row.getString("program"),
          deviceKey = row.getString("device_key");
        if (!programs.has(programId) || !key(deviceKey)) {
          unresolvedRecordCount++;
          continue;
        }
        const device = get(deviceKey, programId);
        if (field !== "lifecycle") {
          device[field]++;
          continue;
        }
        const disposition = row.getString("disposition");
        const replacementDeviceKey = row.getString("replacement_device_key") || null;
        if (
          !(
            (disposition === "lost" && replacementDeviceKey === null) ||
            (disposition === "replaced" &&
              key(replacementDeviceKey) &&
              replacementDeviceKey !== deviceKey)
          )
        ) {
          unresolvedRecordCount++;
          continue;
        }
        device.lifecycle.push({ disposition, replacementDeviceKey });
        if (replacementDeviceKey) get(replacementDeviceKey, programId).replacementReferenceCount++;
      }
    }
    const terminalKeys = new Set(
      [...seen.values()].filter((d) => d.lifecycle.length).map((d) => d.deviceKey),
    );
    const devices = [...seen.values()]
      .sort(
        (a, b) => a.deviceKey.localeCompare(b.deviceKey) || a.programId.localeCompare(b.programId),
      )
      .map((d) => ({
        ...d,
        terminalAnywhere: terminalKeys.has(d.deviceKey),
        offlineEvidenceResolved: false,
        safeToRetire: false,
      }));
    data = {
      schemaVersion: 2,
      kind: "v2_account_device_inventory",
      ownerId: owner,
      devices,
      unresolvedRecordCount,
      ready: false,
      enrolledDeviceSetVerified: false,
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
    };
  });
  return event.json(200, data);
};
module.exports = { read, accountRows };
