/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { explain } = require("./program-model-v2-device-reconciliation.cjs");
const base = () => ({
  schemaVersion: 2,
  kind: "v2_device_cutover_preflight",
  publicationHash: "a".repeat(64),
  ready: false,
  devices: [],
  offlineSyncAuthority: "unverified",
});
test("empty self-reported inventory is never treated as verification", () => {
  const r = explain({ programId: "p", devices: [] }, base(), []);
  assert.equal(r.ready, false);
  assert.equal(r.enrolledDeviceSetVerified, false);
  assert.ok(r.issues.some((x) => x.code === "complete_device_enrollment_cannot_be_inferred"));
});
test("detects missing declarations, unknown reports, stale fingerprints and offline evidence", () => {
  const p = base();
  p.devices = [
    { deviceKey: "android:a", stale: true, pendingAttemptIds: ["execution:attempt"] },
    { deviceKey: "android:orphan", stale: false, pendingAttemptIds: [] },
  ];
  const r = explain(
    {
      programId: "p",
      devices: [{ deviceKey: "android:a" }, { deviceKey: "android:missing" }],
    },
    p,
    [],
  );
  assert.deepEqual(r.missingDeviceKeys, ["android:missing"]);
  assert.deepEqual(r.unknownReportKeys, ["android:orphan"]);
  assert.deepEqual(r.staleDeviceKeys, ["android:a"]);
  assert.equal(r.pendingAttemptCount, 1);
  assert.deepEqual(r.unreceiptedEvidence, [
    {
      deviceKey: "android:a",
      attemptIdentity: "execution:attempt",
    },
  ]);
  assert.equal(r.executionEnabled, false);
});
test("a confirmed server receipt is not equivalent to a drained local queue", () => {
  const p = base();
  p.devices = [
    {
      deviceKey: "android:a",
      stale: false,
      pendingAttemptIds: ["exec:attempt"],
    },
  ];
  const r = explain({ programId: "p", devices: [{ deviceKey: "android:a" }] }, p, ["exec:attempt"]);
  assert.equal(r.unreceiptedEvidence.length, 0);
  assert.equal(r.pendingAttemptCount, 1);
  assert.equal(r.ready, false);
  assert.ok(
    r.issues.some((x) => x.code === "reported_pending_evidence_requires_device_reconciliation"),
  );
});

test("lost device retains missing-report blocker and unresolved offline evidence", () => {
  const result = explain(
    { programId: "p", devices: [{ deviceKey: "android:lost" }] },
    base(),
    [],
    [{ deviceKey: "android:lost", disposition: "lost", replacementDeviceKey: null }],
  );
  assert.deepEqual(result.missingDeviceKeys, ["android:lost"]);
  assert.equal(result.terminalDevices.length, 1);
  assert.equal(result.terminalDevices[0].lastQueueObserved, false);
  assert.equal(result.terminalDevices[0].safeToRetire, false);
  assert.equal(result.terminalDevices[0].offlineEvidenceResolved, false);
  assert.ok(result.issues.some((x) => x.code === "lost_device_offline_evidence_unresolved"));
  assert.ok(result.issues.some((x) => x.code === "complete_device_enrollment_cannot_be_inferred"));
  assert.equal(result.ready, false);
});
test("replacement cannot transfer authority or erase receipts and pending attempts", () => {
  const preflight = base();
  preflight.devices = [
    { deviceKey: "android:old", stale: false, pendingAttemptIds: ["execution:attempt"] },
    { deviceKey: "android:new", stale: false, pendingAttemptIds: [] },
  ];
  const result = explain(
    { programId: "p", devices: [{ deviceKey: "android:old" }, { deviceKey: "android:new" }] },
    preflight,
    ["execution:attempt"],
    [
      {
        deviceKey: "android:old",
        disposition: "replaced",
        replacementDeviceKey: "android:new",
      },
    ],
  );
  assert.equal(result.terminalDevices[0].replacementDeclared, true);
  assert.equal(result.terminalDevices[0].lastReportedPendingAttemptCount, 1);
  assert.deepEqual(result.terminalDevices[0].pendingAttemptIds, ["execution:attempt"]);
  assert.equal(result.unreceiptedEvidence.length, 0);
  assert.equal(result.pendingAttemptCount, 1);
  assert.equal(result.terminalDevices[0].safeToRetire, false);
  assert.equal(result.offlineSyncAuthority, "unverified");
  assert.ok(result.issues.some((x) => x.code === "replaced_device_offline_evidence_unresolved"));
});
test("a missing replacement is flagged and does not hide undeclared reports", () => {
  const preflight = base();
  preflight.devices = [
    {
      deviceKey: "android:unknown",
      stale: true,
      pendingAttemptIds: [],
    },
  ];
  const result = explain(
    { programId: "p", devices: [{ deviceKey: "android:old" }] },
    preflight,
    [],
    [
      {
        deviceKey: "android:old",
        disposition: "replaced",
        replacementDeviceKey: "android:unknown",
      },
    ],
  );
  assert.deepEqual(result.unknownReportKeys, ["android:unknown"]);
  assert.deepEqual(result.missingDeviceKeys, ["android:old"]);
  assert.deepEqual(result.staleDeviceKeys, ["android:unknown"]);
  assert.equal(result.terminalDevices[0].replacementDeclared, false);
  assert.ok(result.issues.some((x) => x.code === "replacement_device_declaration_missing"));
  assert.equal(result.executionEnabled, false);
});
