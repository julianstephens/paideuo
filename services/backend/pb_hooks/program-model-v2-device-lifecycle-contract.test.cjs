/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { validate, project } = require("./program-model-v2-device-lifecycle-contract.cjs");
const base = {
  schemaVersion: 2,
  kind: "v2_device_lifecycle_declaration",
  deviceKey: "android:old",
  operationId: "retire-1",
};
test("loss declarations never resolve offline evidence", () => {
  assert.deepEqual(validate({ ...base, disposition: "lost" }).deviceKey, "android:old");
  const [status] = project(
    ["android:old"],
    [
      {
        deviceKey: "android:old",
        disposition: "lost",
      },
    ],
    [],
  );
  assert.equal(status.offlineEvidenceResolved, false);
  assert.equal(status.safeToRetire, false);
  assert.equal(status.sourceReported, false);
});
test("replacement requires another device identity", () => {
  assert.throws(() => validate({ ...base, disposition: "replaced" }));
  assert.throws(() =>
    validate({ ...base, disposition: "replaced", replacementDeviceKey: "android:old" }),
  );
  assert.doesNotThrow(() =>
    validate({ ...base, disposition: "replaced", replacementDeviceKey: "android:new" }),
  );
});
test("unknown payload fields, blank identifiers and disposition mismatch fail", () => {
  assert.throws(() => validate({ ...base, disposition: "lost", extra: true }));
  assert.throws(() =>
    validate({ ...base, disposition: "lost", replacementDeviceKey: "android:new" }),
  );
  assert.throws(() => validate({ ...base, deviceKey: "", disposition: "lost" }));
  assert.throws(() => validate({ ...base, disposition: "retired" }));
});
test("replacement declaration and queue report do not certify source closure", () => {
  const [status] = project(
    ["android:old", "android:new"],
    [
      {
        deviceKey: "android:old",
        disposition: "replaced",
        replacementDeviceKey: "android:new",
      },
    ],
    ["android:old", "android:new"],
  );
  assert.equal(status.replacementDeclared, true);
  assert.equal(status.sourceReported, true);
  assert.equal(status.offlineEvidenceResolved, false);
  assert.equal(status.safeToRetire, false);
});
test("missing replacement remains visible in diagnostics", () => {
  const [status] = project(
    ["android:old"],
    [
      {
        deviceKey: "android:old",
        disposition: "replaced",
        replacementDeviceKey: "android:missing",
      },
    ],
    [],
  );
  assert.equal(status.replacementDeclared, false);
  assert.equal(status.safeToRetire, false);
});
