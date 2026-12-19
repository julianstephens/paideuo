package cloud.cyborgdev.paideuo

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

// Exact local development origins only. No hosted backend, even in debug builds.
internal fun isV2DeviceRehearsalAllowed(debug: Boolean, origin: String): Boolean =
    debug && origin in setOf("http://127.0.0.1:8090", "http://10.0.2.2:8090")

internal enum class V2RehearsalAction {
    INSPECT_LOCAL, DECLARE, PREPARE, SUBMIT_OR_REPLAY, INSPECT_SERVER
}

internal data class V2RehearsalStatus(
    val currentDevicePresent: Boolean,
    val localReportCount: Int,
    val latestSequence: Int?,
    val latestAcknowledged: Boolean?,
    val pendingAttempts: Int,
    val unresolvedLegacyWorkouts: Int,
    val pendingLegacyMeasurements: Int,
    val pendingNutritionWrites: Int,
    val retainedLogWrites: Int,
    val historicalReportCount: Int,
    val replayed: Boolean?,
    val declaredDevices: Int?,
    val reportedDevices: Int?,
    val serverPendingAttempts: Int?,
    val matchedAcknowledgedReports: Int?,
    val matchedPendingReports: Int?,
    val unmatchedReports: Int?,
    val unrepresentedServerReports: Int?,
    val issueCodes: List<String>,
)

/** Manual evidence-only controls. No result submission, receipt drain or device retirement. */
internal class V2DeviceRehearsal(
    private val api: PaideuoApi,
    private val database: ScheduleDatabase,
    private val identity: V2InstallationIdentity,
) {
    suspend fun run(
        account: ExecutionAccount, programId: String, token: String, action: V2RehearsalAction,
    ): V2RehearsalStatus {
        require(isV2DeviceRehearsalAllowed(BuildConfig.DEBUG, account.origin))
        require(programId.isNotBlank())
        val journal = V2OfflineRepository(database)
        val declarations = V2DeviceDeclarationTransport(api, identity)
        val reports = V2DeviceReportTransport(api, journal)
        var replayed: Boolean? = null
        var snapshot: V2ReconciliationSnapshot? = null
        var parity: V2ReceiptParityPreview? = null
        when (action) {
            V2RehearsalAction.INSPECT_LOCAL -> Unit
            V2RehearsalAction.DECLARE -> {
                replayed = declarations.declare(programId, token, "Android rehearsal").replayed
            }
            V2RehearsalAction.PREPARE -> {
                val device = checkNotNull(identity.existingDeviceKey())
                val inventory = declarations.inventory(programId, token)
                require(inventory.devices.any { it.deviceKey == device })
                reports.prepare(account, programId, device, token)
            }
            V2RehearsalAction.SUBMIT_OR_REPLAY -> {
                val device = checkNotNull(identity.existingDeviceKey())
                replayed = reports.submitSaved(account, programId, device, token).replayed
            }
            V2RehearsalAction.INSPECT_SERVER -> {
                val device = checkNotNull(identity.existingDeviceKey())
                val remote = api.v2ReconciliationSnapshot(token, programId)
                verifyV2ReconciliationSnapshot(programId, remote)
                reviewV2Reconciliation(remote.diagnostics, remote.inventory,
                    journal.pending(account, programId), device)
                snapshot = remote
                parity = V2ReceiptParityReader(database, api).inspect(account, programId, token)
            }
        }
        val local = LocalInstallationInventoryReader(database, identity).inspect(account)
        val programReports = local.reports.filter { it.programId == programId }
        val currentReports = programReports.filter { it.deviceKey == local.existingDeviceKey }
        val latest = currentReports.maxByOrNull { it.sequence }
        return V2RehearsalStatus(
            currentDevicePresent = local.existingDeviceKey != null,
            localReportCount = currentReports.size,
            latestSequence = latest?.sequence,
            latestAcknowledged = latest?.let { it.receiptId != null },
            pendingAttempts = local.attempts.count { it.programId == programId && it.state == "pending" },
            unresolvedLegacyWorkouts = local.unfinishedOrUnsyncedLegacyWorkoutIds.size,
            pendingLegacyMeasurements = local.pendingLegacyMeasurements,
            pendingNutritionWrites = local.pendingNutritionWrites,
            retainedLogWrites = local.retainedLogWrites,
            historicalReportCount = programReports.size - currentReports.size,
            replayed = replayed,
            declaredDevices = snapshot?.inventory?.declaredDeviceCount,
            reportedDevices = snapshot?.diagnostics?.reportedDeviceCount,
            serverPendingAttempts = snapshot?.diagnostics?.pendingAttemptCount,
            matchedAcknowledgedReports = parity?.reportResults?.count { it.status == "matched_acknowledged" },
            matchedPendingReports = parity?.reportResults?.count { it.status == "matched_pending" },
            unmatchedReports = parity?.reportResults?.count { !it.status.startsWith("matched_") },
            unrepresentedServerReports = parity?.serverReportsNotRepresentedCount,
            issueCodes = snapshot?.diagnostics?.issues?.map { it.code } ?: emptyList(),
        )
    }
}

@Composable
internal fun V2DeviceRehearsalPanel(run: suspend (V2RehearsalAction) -> V2RehearsalStatus) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<V2RehearsalStatus?>(null) }
    fun start(action: V2RehearsalAction) {
        if (busy) return
        busy = true
        error = false
        status = null
        scope.launch {
            try { status = run(action) }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { error = true }
            finally { busy = false }
        }
    }
    PaideuoPanel {
        Text("Device observation rehearsal", style = MaterialTheme.typography.titleMedium)
        Text("Disposable loopback candidate only. Execution and completion remain disabled.")
        OutlinedButton(onClick = { start(V2RehearsalAction.INSPECT_LOCAL) }, enabled = !busy) {
            Text("Inspect local journal")
        }
        OutlinedButton(onClick = { start(V2RehearsalAction.DECLARE) }, enabled = !busy) {
            Text("Declare this installation")
        }
        OutlinedButton(onClick = { start(V2RehearsalAction.PREPARE) }, enabled = !busy) {
            Text("Save queue observation")
        }
        OutlinedButton(onClick = { start(V2RehearsalAction.SUBMIT_OR_REPLAY) }, enabled = !busy) {
            Text("Send or replay saved observation")
        }
        OutlinedButton(onClick = { start(V2RehearsalAction.INSPECT_SERVER) }, enabled = !busy) {
            Text("Inspect server reconciliation")
        }
        if (busy) Text("Working…")
        if (error) Text("Action failed. Inspect the local journal before retrying.",
            color = MaterialTheme.colorScheme.error)
        status?.let { s ->
            Text("Installation key present: ${s.currentDevicePresent}")
            Text("Local observations: ${s.localReportCount}; historical keys: ${s.historicalReportCount}")
            Text("Latest sequence: ${s.latestSequence ?: "none"}; acknowledged: ${s.latestAcknowledged ?: "none"}")
            Text("Pending V2 attempts: ${s.pendingAttempts}")
            Text("Account legacy workouts: ${s.unresolvedLegacyWorkouts}; measurements: ${s.pendingLegacyMeasurements}")
            Text("Nutrition writes: ${s.pendingNutritionWrites}; retained log writes: ${s.retainedLogWrites}")
            s.replayed?.let { Text("Server replayed: $it") }
            s.declaredDevices?.let { Text("Declared devices: $it; reported: ${s.reportedDevices}; pending attempts: ${s.serverPendingAttempts}") }
            s.matchedAcknowledgedReports?.let {
                Text("Report parity: acknowledged $it; pending ${s.matchedPendingReports}; unmatched ${s.unmatchedReports}; server-only ${s.unrepresentedServerReports}")
            }
            s.issueCodes.forEach { Text(it, style = MaterialTheme.typography.bodySmall) }
        }
    }
}
