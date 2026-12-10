package cloud.cyborgdev.paideuo

import androidx.health.connect.client.HealthConnectClient
import androidx.compose.ui.platform.LocalContext
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import retrofit2.HttpException

internal fun heartRateTimestamp(ms: Long?): String =
    ms?.let {
        DateTimeFormatter.ofPattern("MMM d, h:mm a").withZone(ZoneId.systemDefault())
            .format(Instant.ofEpochMilli(it))
    } ?: "Not scheduled"

/** Cloud check results are authoritative; Health Connect is a separate, explicit on-device import. */
@Composable
internal fun HeartRateSyncScreen(
    log: TrainingLog,
    ownerId: String,
    sessionId: String,
    onBack: () -> Unit,
    onHealthConnect: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val local = remember(context) { HealthConnectRepository(context) }
    val sdk = remember(context) { HealthConnectClient.getSdkStatus(context) }
    var localPermission by remember(ownerId) { mutableStateOf("Checking…") }
    LaunchedEffect(ownerId, sdk) {
        localPermission = when (sdk) {
            HealthConnectClient.SDK_AVAILABLE -> try {
                val granted = local.permissions(local.client())
                if (canReadHeartRate(granted)) "Heart-rate read permission granted"
                else "Heart-rate read permission missing"
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                "Could not read permission status"
            }
            HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED ->
                "Health Connect provider must be installed or updated"
            else -> "Health Connect unsupported on this device"
        }
    }
    var status by remember(ownerId, sessionId) { mutableStateOf<HeartRateSyncStatus?>(null) }
    var loading by remember(ownerId, sessionId) { mutableStateOf(true) }
    var syncing by remember(ownerId, sessionId) { mutableStateOf(false) }
    var error by remember(ownerId, sessionId) { mutableStateOf<String?>(null) }
    var lastRequest by remember(ownerId, sessionId) { mutableStateOf<String?>(null) }

    suspend fun load(retry: Boolean) {
        try {
            error = null
            // POST reports the cloud attempt; GET resolves the canonical selected recording
            // (including an independently stored Health Connect copy).
            if (retry) log.retryHeartRate(ownerId, sessionId)
            val response = log.heartRateStatus(ownerId, sessionId)
            status = HeartRateSyncStatus.from(response)
            lastRequest = if (retry) "Cloud synchronization attempted." else null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (exception: Exception) {
            error = (exception as? HttpException)?.paideuoMessage()
                ?: if (retry) "Cloud sync failed. The previous recording was not changed."
                else "Could not load heart-rate status. Check your connection and retry."
        } finally {
            if (retry) syncing = false else loading = false
        }
    }
    LaunchedEffect(ownerId, sessionId) {
        loading = true
        status = null
        load(retry = false)
    }

    val current = status
    PaideuoScreen(
        header = { PaideuoHeader("Workout", onBack, enabled = !syncing) },
        footer = {
            WorkoutSecondaryButton("Return to workout", enabled = !syncing, onClick = onBack)
        },
    ) {
        PaideuoTitle("Heart rate sync", "Workout data · synchronization",
            "Google Health cloud status and local recording options")
        if (loading) CircularProgressIndicator()
        current?.let { state ->
            PaideuoPanel(highlighted = state.kind == HeartRateSyncKind.WAITING) {
                PaideuoStatus(when (state.kind) {
                    HeartRateSyncKind.READY -> "Recording saved"
                    HeartRateSyncKind.WAITING -> "Waiting for data"
                    HeartRateSyncKind.STALE -> "Recording out of date"
                    else -> "Attention needed"
                })
                Text(state.headline, style = MaterialTheme.typography.titleLarge)
                Text(state.explanation, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            PaideuoPanel {
                Text("Synchronization status", style = MaterialTheme.typography.titleMedium)
                Text("Last attempt: ${heartRateTimestamp(state.attemptedAt)}")
                Text("Outcome: ${state.outcome?.replace('_', ' ') ?: "Not attempted"}")
                Text("Next automatic cloud check: ${heartRateTimestamp(state.nextSyncAt)}")
                Text("Saved recording: ${state.provider ?: "None"}")
                state.sampleCount?.let { Text("Samples: $it") }
                if (state.stale) Text("Saved recording belongs to an earlier workout timing window.",
                    color = MaterialTheme.colorScheme.error)
                state.sources.forEach { Text("Source: $it", color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            if (state.kind == HeartRateSyncKind.WAITING) PaideuoPanel {
                Text("What you can do", style = MaterialTheme.typography.titleMedium)
                Text("Keep the workout unchanged. A provider can publish samples later. A missing sample response is not proof of a missing workout.")
            }
            if (state.kind == HeartRateSyncKind.PERMISSION_DENIED ||
                state.kind == HeartRateSyncKind.NOT_CONNECTED
            ) PaideuoPanel {
                Text("Provider access", style = MaterialTheme.typography.titleMedium)
                Text("Reconnect or review Google Health access in the web Settings page. Health Connect permissions are managed separately on this device.")
            }
            if (state.canRetryCloud) {
                WorkoutSecondaryButton(if (syncing) "Checking Google Health…" else "Check Google Health again",
                    enabled = !syncing && !loading) {
                    syncing = true
                    scope.launch { load(retry = true) }
                }
            }
        }
        PaideuoPanel {
            Text("On-device recording", style = MaterialTheme.typography.titleMedium)
            Text("Health Connect can read locally available heart-rate samples, independently of the Google Health cloud connection. Exercise-session access is optional.")
            Text(localPermission, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text("A missing recording does not establish that heart-rate data is unsupported. The import screen can inspect locally available data.",
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            WorkoutSecondaryButton("Import from Health Connect", enabled = !syncing,
                onClick = onHealthConnect)
        }
        WorkoutSecondaryButton("Refresh status", enabled = !syncing && !loading) {
            loading = true
            scope.launch { load(retry = false) }
        }
        lastRequest?.let { LogStatus(it) }
        error?.let { LogStatus(it, error = true) }
    }
}
