package cloud.cyborgdev.paideuo

import androidx.room.withTransaction
import kotlinx.serialization.Serializable

@Serializable
data class V2AccountLifecycleEvidence(
    val disposition: String,
    val replacementDeviceKey: String?,
)

@Serializable
data class V2AccountDeviceEvidence(
    val deviceKey: String,
    val programId: String,
    val declarationCount: Int,
    val credentialCount: Int,
    val reportCount: Int,
    val lifecycle: List<V2AccountLifecycleEvidence>,
    val replacementReferenceCount: Int,
    val terminalAnywhere: Boolean,
    val offlineEvidenceResolved: Boolean,
    val safeToRetire: Boolean,
)

@Serializable
data class V2AccountDeviceInventory(
    val schemaVersion: Int,
    val kind: String,
    val ownerId: String,
    val devices: List<V2AccountDeviceEvidence>,
    val unresolvedRecordCount: Int,
    val ready: Boolean,
    val enrolledDeviceSetVerified: Boolean,
    val executionEnabled: Boolean,
    val completionEnabled: Boolean,
    val offlineSyncAuthority: String,
)

internal fun verifyV2AccountInventory(account: ExecutionAccount, inventory: V2AccountDeviceInventory) {
    require(inventory.schemaVersion == 2 && inventory.kind == "v2_account_device_inventory")
    require(inventory.ownerId == account.ownerId)
    require(!inventory.ready && !inventory.enrolledDeviceSetVerified &&
        !inventory.executionEnabled && !inventory.completionEnabled &&
        inventory.offlineSyncAuthority == "unverified")
    require(inventory.unresolvedRecordCount >= 0)
    val key = Regex("^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")
    val devices = inventory.devices
    require(devices.map { it.programId to it.deviceKey }.distinct().size == devices.size)
    val terminalKeys = devices.filter { it.lifecycle.isNotEmpty() }.map { it.deviceKey }.toSet()
    require(devices.all { d ->
        d.programId.isNotBlank() && key.matches(d.deviceKey) &&
            d.declarationCount >= 0 && d.credentialCount >= 0 && d.reportCount >= 0 &&
            d.replacementReferenceCount >= 0 && !d.offlineEvidenceResolved && !d.safeToRetire &&
            d.terminalAnywhere == (d.deviceKey in terminalKeys) &&
            d.lifecycle.all { e ->
                (e.disposition == "lost" && e.replacementDeviceKey == null) ||
                    (e.disposition == "replaced" && e.replacementDeviceKey != null &&
                        e.replacementDeviceKey != d.deviceKey && key.matches(e.replacementDeviceKey) &&
                        devices.any { it.programId == d.programId && it.deviceKey == e.replacementDeviceKey })
            }
    })
}

internal data class LocalV2AttemptEvidence(
    val programId: String, val executionId: String, val attemptId: String,
    val operationId: String, val state: String, val receiptId: String?,
)

internal data class LocalV2ReportEvidence(
    val programId: String, val deviceKey: String, val sequence: Int,
    val operationId: String, val receiptId: String?,
)

internal data class LocalInstallationInventory(
    val existingDeviceKey: String?,
    val attempts: List<LocalV2AttemptEvidence>,
    val reports: List<LocalV2ReportEvidence>,
    val unfinishedOrUnsyncedLegacyWorkoutIds: List<String>,
    val pendingLegacyMeasurements: Int,
    val pendingNutritionWrites: Int,
    val retainedLogWrites: Int,
    val safeToCutover: Boolean = false,
)

/** Single local read transaction. Never sends payloads, generates an identity or acknowledges evidence. */
internal class LocalInstallationInventoryReader(
    private val database: ScheduleDatabase,
    private val identity: V2InstallationIdentity,
) {
    suspend fun inspect(account: ExecutionAccount): LocalInstallationInventory {
        val existing = identity.existingDeviceKey()
        return database.withTransaction {
            val dao = database.v2Offline()
            val attempts = dao.accountAttempts(account.origin, account.ownerId).map { row ->
                // Keep unexpected states or missing receipts visible as unresolved rather than filtering.
                LocalV2AttemptEvidence(row.programId,row.executionId,row.attemptId,
                    row.operationId,row.state,row.receiptId)
            }
            val reports = dao.accountReports(account.origin,account.ownerId).map { row ->
                LocalV2ReportEvidence(row.programId,row.deviceKey,row.sequence,row.operationId,row.receiptId)
            }
            val workouts = dao.accountLegacyWorkouts(account.origin,account.ownerId)
                .filter { it.state != ExecutionState.synced || it.needsStrengthSetSync }.map { it.id }
            LocalInstallationInventory(existing,attempts,reports,workouts,
                dao.pendingLegacyMeasurements(account.origin,account.ownerId),
                dao.pendingNutritionWrites(account.origin,account.ownerId),
                dao.retainedLogWrites(account.origin,account.ownerId))
        }
    }
}

internal data class AccountInstallationReview(
    val local: LocalInstallationInventory,
    val server: V2AccountDeviceInventory,
    val localReportKeysAbsentFromServerDeclarations: List<Pair<String, String>>,
    val historicalLocalDeviceKeys: List<String>,
    val currentDeviceTerminal: Boolean,
    val currentDeviceKnown: Boolean,
    // Attempt records predate device-key attribution: do not assign them to the current key.
    val unattributedAttemptCount: Int,
    val safeToCutover: Boolean = false,
)

internal fun reviewAccountInstallations(
    account: ExecutionAccount,
    local: LocalInstallationInventory,
    server: V2AccountDeviceInventory,
): AccountInstallationReview {
    verifyV2AccountInventory(account,server)
    val declared = server.devices.filter { it.declarationCount == 1 }
        .map { it.programId to it.deviceKey }.toSet()
    val localKeys = local.reports.map { it.programId to it.deviceKey }.distinct()
    return AccountInstallationReview(
        local,server,
        localKeys.filter { it !in declared }.sortedWith(compareBy({ it.first }, { it.second })),
        local.reports.map { it.deviceKey }.distinct().filter { it != local.existingDeviceKey }.sorted(),
        server.devices.any { it.deviceKey == local.existingDeviceKey && it.terminalAnywhere },
        declared.any { it.second == local.existingDeviceKey },
        local.attempts.size,
    )
}

/** Manual diagnostic; no automatic enrollment, queue submission or removal. */
internal class AccountInstallationReader(
    private val api: PaideuoApi,
    private val local: LocalInstallationInventoryReader,
) {
    suspend fun inspect(account: ExecutionAccount, token: String): AccountInstallationReview {
        val inventory = api.v2AccountDeviceInventory(token)
        verifyV2AccountInventory(account,inventory)
        return reviewAccountInstallations(account,local.inspect(account),inventory)
    }
}
