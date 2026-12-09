package cloud.cyborgdev.paideuo

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.health.connect.client.PermissionController
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import retrofit2.HttpException

/**
 * Workout-specific, foreground-only import. The user previews sources and timestamps
 * before any samples leave their device.
 */
@Composable
internal fun HealthConnectImportScreen(
    log: TrainingLog,
    ownerId: String,
    sessionId: String,
    onBack: () -> Unit,
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val repository = remember(context) { HealthConnectRepository(context) }
    val scope = rememberCoroutineScope()
    val available = remember { repository.available() }
    val client = remember(available) { if (available) repository.client() else null }
    var permissions by remember { mutableStateOf<Set<String>>(emptySet()) }
    var startMs by remember { mutableStateOf<Long?>(null) }
    var stopMs by remember { mutableStateOf<Long?>(null) }
    var preview by remember { mutableStateOf<LocalHeartRatePreview?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var success by remember { mutableStateOf<String?>(null) }

    val requestPermission = rememberLauncherForActivityResult(
        PermissionController.createRequestPermissionResultContract()
    ) { granted ->
        permissions = granted
        preview = null
        if (!granted.containsAll(healthConnectReadPermissions)) {
            error = "Heart rate and Exercise read permissions are required. You can change them in Health Connect."
        } else error = null
    }

    LaunchedEffect(ownerId, sessionId, client) {
        preview = null
        error = null
        success = null
        startMs = null
        stopMs = null
        try {
            val window = log.healthWindow(ownerId, sessionId)
            startMs = window["startedAt"]?.jsonPrimitive?.longOrNull
            stopMs = window["stoppedAt"]?.jsonPrimitive?.longOrNull
            if (startMs == null || stopMs == null) error = "The workout has no valid completed timing."
            if (client != null) permissions = repository.permissions(client)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (exception: Exception) {
            error = (exception as? HttpException)?.paideuoMessage()
                ?: "Could not load this workout's timing window. Check your connection."
        }
    }

    val canRead = client != null && permissions.containsAll(healthConnectReadPermissions)
    val result = preview
    val canImport = result != null && result.sampleCount in 1..15000 &&
        result.sources.size <= 16 && !busy && success == null

    PaideuoScreen(
        header = { PaideuoHeader("Workout", onBack, enabled = !busy) },
        footer = {
            if (canImport && result != null) {
                WorkoutPrimaryButton("Import ${result.sampleCount} heart-rate samples", !busy) {
                    busy = true
                    error = null
                    scope.launch {
                        try {
                            val response = log.importHealthRecording(ownerId, sessionId, result.upload())
                            success = "Recording ${response["status"]?.jsonPrimitive?.content ?: "saved"}. It is now available in Paideuo."
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (exception: Exception) {
                            error = (exception as? HttpException)?.paideuoMessage()
                                ?: "Import failed. The local recording was not discarded; retry after checking your connection."
                        } finally {
                            busy = false
                        }
                    }
                }
            }
        },
    ) {
        WorkoutScreenTitle("Import heart rate", "Health Connect", "Review before saving to Paideuo")
        if (!available) {
            Text("Health Connect is unavailable on this device. Google Health cloud sync remains available.")
        } else {
            PaideuoPanel {
                Text("Read permissions")
                Text("Heart rate: ${if (androidx.health.connect.client.permission.HealthPermission.getReadPermission(androidx.health.connect.client.records.HeartRateRecord::class) in permissions) "granted" else "missing"}")
                Text("Exercise: ${if (androidx.health.connect.client.permission.HealthPermission.getReadPermission(androidx.health.connect.client.records.ExerciseSessionRecord::class) in permissions) "granted" else "missing"}")
                if (!canRead) {
                    WorkoutSecondaryButton("Grant Health Connect read access") {
                        requestPermission.launch(healthConnectReadPermissions)
                    }
                }
            }
            val start = startMs
            val stop = stopMs
            if (start != null && stop != null) {
                PaideuoPanel {
                    Text("Completed workout window")
                    Text("${Instant.ofEpochMilli(start)} – ${Instant.ofEpochMilli(stop)}")
                    Text("Samples outside this window will not be imported.")
                }
                if (canRead) WorkoutSecondaryButton(
                    if (busy) "Reading…" else "Preview on-device recording",
                ) {
                    busy = true
                    error = null
                    success = null
                    preview = null
                    scope.launch {
                        try {
                            preview = repository.preview(checkNotNull(client), start, stop)
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (exception: Exception) {
                            error = "Health Connect read failed (${exception.javaClass.simpleName}). Check permissions and retry."
                        } finally {
                            busy = false
                        }
                    }
                }
            }
            if (busy) CircularProgressIndicator()
            result?.let { recording ->
                PaideuoPanel {
                    Text("Preview: ${recording.sampleCount} heart-rate samples")
                    Text("Coverage: ${recording.firstSampleAt?.let(Instant::ofEpochMilli) ?: "none"} – ${recording.lastSampleAt?.let(Instant::ofEpochMilli) ?: "none"}")
                    Text("Sources")
                    recording.sources.forEach { source ->
                        Text("${source.packageName}: ${source.sampleCount} samples")
                    }
                    Text("Overlapping exercise sessions: ${recording.exerciseMatches.size}")
                    recording.exerciseMatches.take(5).forEach { match ->
                        Text("${match.packageName} · ${match.start} – ${match.end}")
                    }
                    if (recording.exerciseMatches.isEmpty()) {
                        Text("No exercise session matched. The recording can still be matched by workout timing.")
                    }
                    if (recording.sampleCount == 0) Text("No samples available. Nothing will be uploaded.")
                    if (recording.sampleCount > 15000 || recording.sources.size > 16)
                        Text("The recording exceeds the safe import limit. Nothing will be uploaded.")
                    Text("Import explicitly saves the samples to your private Paideuo account. Google Health cloud recordings are kept separately.")
                }
            }
        }
        error?.let { LogStatus(it, error = true) }
        success?.let { LogStatus(it) }
    }
}
