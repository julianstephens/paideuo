/* oxlint-disable import/no-commonjs */
// Observational evidence never authorizes execution. The stopped-copy
// cutover retires these empty collections; retain the handlers for testing
// on disposable pre-cutover databases only.
const deviceCollections = [
  "paideuo_v2_device_sync_reports",
  "paideuo_v2_device_registry",
  "paideuo_v2_device_lifecycle",
  "paideuo_v2_device_credentials",
  "paideuo_v2_device_roster_assertions",
];
const rehearsalCollection = "paideuo_v2_rehearsal_results";
const requireStorage = (db) => {
  for (const name of deviceCollections) {
    try {
      db.findCollectionByNameOrId(name);
    } catch {
      throw new ApiError(403, "Migration observation has been retired.");
    }
  }
};
module.exports = { deviceCollections, rehearsalCollection, requireStorage };
