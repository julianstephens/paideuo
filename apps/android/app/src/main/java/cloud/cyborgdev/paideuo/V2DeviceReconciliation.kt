package cloud.cyborgdev.paideuo

import kotlinx.serialization.Serializable

/**
 * Reconciliation diagnostics never authorize V2 execution. They describe
 * server-observed evidence, not a verified inventory of all installations.
 */
@Serializable
data class V2DeviceReconciliationDiagnostics(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val publicationHash: String,
    val declaredDeviceCount: Int,
    val reportedDeviceCount: Int,
    val missingDeviceKeys: List<String>,
    val unknownReportKeys: List<String>,
    val staleDeviceKeys: List<String>,
    val pendingAttemptCount: Int,
    val unreceiptedEvidence: List<V2UnreceiptedEvidence>,
    val terminalDevices: List<V2TerminalDeviceEvidence> = emptyList(),
    val issues: List<V2ReconciliationIssue>,
    val ready: Boolean,
    val executionEnabled: Boolean,
    val completionEnabled: Boolean,
    val enrolledDeviceSetVerified: Boolean,
    val offlineSyncAuthority: String,
)

@Serializable
data class V2ReconciliationSnapshot(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val inventory: V2ProvisionalDeviceInventory,
    val diagnostics: V2DeviceReconciliationDiagnostics,
    val ready: Boolean,
    val executionEnabled: Boolean,
    val completionEnabled: Boolean,
    val enrolledDeviceSetVerified: Boolean,
    val offlineSyncAuthority: String,
)

internal fun verifyV2ReconciliationSnapshot(
    programId: String,
    snapshot: V2ReconciliationSnapshot,
) {
    require(snapshot.schemaVersion == 2 &&
        snapshot.kind == "v2_device_reconciliation_snapshot")
    require(snapshot.programId == programId)
    require(!snapshot.ready && !snapshot.executionEnabled &&
        !snapshot.completionEnabled && !snapshot.enrolledDeviceSetVerified)
    require(snapshot.offlineSyncAuthority == "unverified")
    verifyV2DeviceReconciliation(programId, snapshot.diagnostics)
    verifyV2ProvisionalInventory(programId, snapshot.inventory)
}

@Serializable
data class V2UnreceiptedEvidence(
    val deviceKey: String,
    val attemptIdentity: String,
)

@Serializable
data class V2TerminalDeviceEvidence(
    val deviceKey: String,
    val disposition: String,
    val replacementDeviceKey: String? = null,
    val replacementDeclared: Boolean,
    val lastQueueObserved: Boolean,
    val lastReportedPendingAttemptCount: Int,
    val pendingAttemptIds: List<String>,
    val offlineEvidenceResolved: Boolean,
    val safeToRetire: Boolean,
)

@Serializable
data class V2ReconciliationIssue(
    val code: String,
    val deviceKeys: List<String>? = null,
    val attemptCount: Int? = null,
)

internal fun verifyV2DeviceReconciliation(
    expectedProgramId: String,
    diagnostics: V2DeviceReconciliationDiagnostics,
) {
    require(diagnostics.schemaVersion == 2 &&
        diagnostics.kind == "v2_device_reconciliation_diagnostics")
    require(diagnostics.programId == expectedProgramId)
    require(diagnostics.publicationHash.matches(Regex("^[a-f0-9]{64}$")))
    require(!diagnostics.ready && !diagnostics.executionEnabled &&
        !diagnostics.completionEnabled && !diagnostics.enrolledDeviceSetVerified)
    require(diagnostics.offlineSyncAuthority == "unverified")
    require(diagnostics.declaredDeviceCount >= 0 &&
        diagnostics.reportedDeviceCount >= 0 &&
        diagnostics.pendingAttemptCount >= 0)
    require(diagnostics.missingDeviceKeys.distinct().size == diagnostics.missingDeviceKeys.size)
    require(diagnostics.unknownReportKeys.distinct().size == diagnostics.unknownReportKeys.size)
    require(diagnostics.staleDeviceKeys.distinct().size == diagnostics.staleDeviceKeys.size)
    require(diagnostics.terminalDevices.map { it.deviceKey }.distinct().size ==
        diagnostics.terminalDevices.size)
    require(diagnostics.terminalDevices.all {
        it.deviceKey.isNotBlank() &&
            (it.disposition == "lost" || it.disposition == "replaced") &&
            (if (it.disposition == "lost") it.replacementDeviceKey == null
                else !it.replacementDeviceKey.isNullOrBlank()) &&
            !it.offlineEvidenceResolved && !it.safeToRetire &&
            it.lastReportedPendingAttemptCount == it.pendingAttemptIds.size &&
            (it.lastQueueObserved || it.lastReportedPendingAttemptCount == 0) &&
            it.pendingAttemptIds.all { id -> id.isNotBlank() }
    }) {
        "Terminal lifecycle declarations cannot assert offline evidence closure."
    }
    require(diagnostics.issues.any {
        it.code == "complete_device_enrollment_cannot_be_inferred"
    }) {
        "Server omitted the mandatory unknown-device enrollment blocker."
    }
    require(diagnostics.issues.all { !it.code.isBlank() &&
        (it.attemptCount == null || it.attemptCount >= 0) })
}

data class V2ReconciliationReview(
    val programId: String,
    val currentDeviceKey: String,
    val currentDeviceDeclared: Boolean,
    val currentDeviceHasKnownReport: Boolean,
    val locallyPendingAttemptIds: List<String>,
    val serverPendingAttemptCount: Int,
    val serverUnreceiptedAttemptIds: List<String>,
    val missingDeviceKeys: List<String>,
    val unknownReportKeys: List<String>,
    val staleDeviceKeys: List<String>,
    val issueCodes: List<String>,
    val terminalDevices: List<V2TerminalDeviceEvidence> = emptyList(),
    val safeToCutover: Boolean = false,
)

/**
 * Compares independent local Room evidence to server observations. A local
 * attempt is never removed based on an empty server list or a receipt seen
 * on another device; this object is intended for diagnostics only.
 */
internal fun reviewV2Reconciliation(
    diagnostics: V2DeviceReconciliationDiagnostics,
    inventory: V2ProvisionalDeviceInventory,
    localPending: List<V2OfflineAttempt>,
    currentDeviceKey: String,
): V2ReconciliationReview {
    verifyV2DeviceReconciliation(diagnostics.programId, diagnostics)
    verifyV2ProvisionalInventory(diagnostics.programId, inventory)
    require(currentDeviceKey.isNotBlank())
    require(diagnostics.declaredDeviceCount == inventory.declaredDeviceCount)
    // Both responses describe the same provisional declarations. Refuse
    // contradictory snapshots rather than presenting a misleading review.
    val declaredKeys = inventory.devices.map { it.deviceKey }.toSet()
    val reportedKeys = inventory.devices.filter { it.reported }.map { it.deviceKey }.toSet()
    require(diagnostics.missingDeviceKeys.toSet() ==
        (declaredKeys - reportedKeys)) {
        "Reconciliation diagnostics disagree with the declared-device inventory."
    }
    require(diagnostics.unknownReportKeys.none { it in declaredKeys }) {
        "A known declaration cannot simultaneously be an unknown report."
    }
    require(diagnostics.unknownReportKeys.toSet() == inventory.unknownReportKeys.toSet()) {
        "Reconciliation diagnostics disagree with undeclared-device reports."
    }
    require(diagnostics.staleDeviceKeys.all {
        it in reportedKeys || it in diagnostics.unknownReportKeys
    }) {
        "A stale report must belong to a server-reported device, declared or unknown."
    }
    require(diagnostics.reportedDeviceCount >= reportedKeys.size) {
        "The server report count cannot omit reported declarations."
    }
    require(diagnostics.unreceiptedEvidence.all {
        it.deviceKey.isNotBlank() && it.attemptIdentity.isNotBlank()
    }) {
        "Unreceipted evidence must retain its device and attempt identity."
    }
    require(diagnostics.terminalDevices.all { it.deviceKey in declaredKeys }) {
        "Terminal lifecycle evidence must refer to a declared device."
    }
    require(diagnostics.terminalDevices.all {
        it.disposition != "replaced" ||
            it.replacementDeclared ==
                (it.replacementDeviceKey?.let { key -> key in declaredKeys } == true)
    }) {
        "Replacement declaration status disagrees with the provisional inventory."
    }
    require(localPending.all { it.programId == diagnostics.programId &&
        it.state == "pending" })
    val device = inventory.devices.find { it.deviceKey == currentDeviceKey }
    val pending = localPending.map { "${it.executionId}:${it.attemptId}" }.distinct().sorted()
    return V2ReconciliationReview(
        programId = diagnostics.programId,
        currentDeviceKey = currentDeviceKey,
        currentDeviceDeclared = device != null,
        currentDeviceHasKnownReport = device?.reported == true,
        locallyPendingAttemptIds = pending,
        serverPendingAttemptCount = diagnostics.pendingAttemptCount,
        serverUnreceiptedAttemptIds = diagnostics.unreceiptedEvidence
            .map { it.attemptIdentity }.distinct().sorted(),
        missingDeviceKeys = diagnostics.missingDeviceKeys,
        unknownReportKeys = diagnostics.unknownReportKeys,
        staleDeviceKeys = diagnostics.staleDeviceKeys,
        issueCodes = diagnostics.issues.map { it.code },
        terminalDevices = diagnostics.terminalDevices,
        safeToCutover = false,
    )
}
