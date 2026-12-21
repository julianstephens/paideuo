/* oxlint-disable import/no-commonjs */
// Read-only cutover diagnostics. All observations are untrusted and can never
// certify complete device enrollment or permission to execute a V2 workout.
const explain = (inventory, preflight, receiptedIds = [], lifecycle = []) => {
  const known = new Set(inventory.devices.map((d) => d.deviceKey));
  const latest = new Map(preflight.devices.map((d) => [d.deviceKey, d]));
  const confirmed = new Set(receiptedIds);
  const issues = [];
  const pending = new Set();
  const declaredMissing = inventory.devices
    .filter((d) => !latest.has(d.deviceKey))
    .map((d) => d.deviceKey)
    .sort();
  const unknownReports = preflight.devices
    .filter((d) => !known.has(d.deviceKey))
    .map((d) => d.deviceKey)
    .sort();
  const stale = preflight.devices
    .filter((d) => d.stale)
    .map((d) => d.deviceKey)
    .sort();
  const evidenceWithoutReceipt = [];
  for (const d of preflight.devices) {
    for (const id of d.pendingAttemptIds) {
      pending.add(id);
      if (!confirmed.has(id))
        evidenceWithoutReceipt.push({
          deviceKey: d.deviceKey,
          attemptIdentity: id,
        });
    }
  }
  evidenceWithoutReceipt.sort(
    (a, b) =>
      a.deviceKey.localeCompare(b.deviceKey) || a.attemptIdentity.localeCompare(b.attemptIdentity),
  );
  if (declaredMissing.length)
    issues.push({
      code: "declared_devices_without_queue_observation",
      deviceKeys: declaredMissing,
    });
  if (unknownReports.length)
    issues.push({
      code: "queue_reports_from_undeclared_devices",
      deviceKeys: unknownReports,
    });
  if (stale.length)
    issues.push({
      code: "stale_device_publication_fingerprint",
      deviceKeys: stale,
    });
  if (evidenceWithoutReceipt.length)
    issues.push({
      code: "reported_attempts_without_durable_result_receipt",
      attemptCount: evidenceWithoutReceipt.length,
    });
  // A receipt does not make a local queue empty or prove a device is online.
  if (pending.size)
    issues.push({
      code: "reported_pending_evidence_requires_device_reconciliation",
      attemptCount: pending.size,
    });
  // A lifecycle declaration is evidence of user intent, not proof that the
  // installation was wiped, that its queue is available, or that its attempts
  // have been durably received. Preserve missing/stale/pending blockers.
  const terminalDevices = lifecycle
    .map((event) => {
      const report = latest.get(event.deviceKey);
      const pendingIdentities = report ? report.pendingAttemptIds.slice().sort() : [];
      return {
        deviceKey: event.deviceKey,
        disposition: event.disposition,
        replacementDeviceKey: event.disposition === "replaced" ? event.replacementDeviceKey : null,
        replacementDeclared:
          event.disposition === "replaced" && known.has(event.replacementDeviceKey),
        lastQueueObserved: !!report,
        lastReportedPendingAttemptCount: pendingIdentities.length,
        pendingAttemptIds: pendingIdentities,
        offlineEvidenceResolved: false,
        safeToRetire: false,
      };
    })
    .sort((a, b) => a.deviceKey.localeCompare(b.deviceKey));
  for (const device of terminalDevices) {
    issues.push({
      code:
        device.disposition === "lost"
          ? "lost_device_offline_evidence_unresolved"
          : "replaced_device_offline_evidence_unresolved",
      deviceKeys: [device.deviceKey],
    });
    if (device.disposition === "replaced" && !device.replacementDeclared)
      issues.push({
        code: "replacement_device_declaration_missing",
        deviceKeys: [device.replacementDeviceKey],
      });
  }
  issues.push({ code: "complete_device_enrollment_cannot_be_inferred" });
  return {
    schemaVersion: 2,
    kind: "v2_device_reconciliation_diagnostics",
    programId: inventory.programId,
    publicationHash: preflight.publicationHash,
    declaredDeviceCount: inventory.devices.length,
    reportedDeviceCount: preflight.devices.length,
    missingDeviceKeys: declaredMissing,
    unknownReportKeys: unknownReports,
    staleDeviceKeys: stale,
    pendingAttemptCount: pending.size,
    unreceiptedEvidence: evidenceWithoutReceipt,
    terminalDevices,
    issues,
    ready: false,
    executionEnabled: false,
    completionEnabled: false,
    enrolledDeviceSetVerified: false,
    offlineSyncAuthority: "unverified",
  };
};
module.exports = { explain };
