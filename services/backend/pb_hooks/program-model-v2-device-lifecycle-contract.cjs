/* oxlint-disable import/no-commonjs */
// User statements of loss/replacement are recorded; no observation proves
// the device was wiped, its queue drained, or its identity relinquished.
const key = (x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(x);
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
          "deviceKey",
          "operationId",
          "disposition",
          "replacementDeviceKey",
        ].includes(k),
    ) ||
    input.schemaVersion !== 2 ||
    input.kind !== "v2_device_lifecycle_declaration" ||
    !key(input.deviceKey) ||
    !key(input.operationId) ||
    !["lost", "replaced"].includes(input.disposition) ||
    (input.disposition === "replaced"
      ? !key(input.replacementDeviceKey) || input.replacementDeviceKey === input.deviceKey
      : input.replacementDeviceKey !== undefined)
  )
    throw Error("Invalid V2 device lifecycle declaration.");
  return input;
};
const project = (declarations, events, reports) => {
  const known = new Set(declarations);
  const observed = new Set(reports);
  return events.map((event) => {
    const replacementDeclared =
      event.disposition === "replaced" && known.has(event.replacementDeviceKey);
    return {
      deviceKey: event.deviceKey,
      disposition: event.disposition,
      replacementDeviceKey: event.disposition === "replaced" ? event.replacementDeviceKey : null,
      replacementDeclared,
      sourceReported: observed.has(event.deviceKey),
      // Neither owner declaration nor replacement means a lost phone's
      // offline queue was drained or is recoverable.
      offlineEvidenceResolved: false,
      safeToRetire: false,
    };
  });
};
module.exports = { validate, project };
