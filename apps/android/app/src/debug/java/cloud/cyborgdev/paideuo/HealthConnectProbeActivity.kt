package cloud.cyborgdev.paideuo

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

// Debug-only, read-only feasibility probe. No backend connection, uploads or raw BPM logging.
private val readPermissions = setOf(
    HealthPermission.getReadPermission(HeartRateRecord::class),
    HealthPermission.getReadPermission(ExerciseSessionRecord::class),
)

private const val KNOWN_START = "2026-12-05T15:54:00Z"
private const val KNOWN_END = "2026-12-05T17:00:00Z"

class HealthConnectProbeActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            PaideuoTheme {
                Surface(color = MaterialTheme.colorScheme.background) {
                    HealthConnectProbe()
                }
            }
        }
    }
}

class HealthConnectProbeRationaleActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            PaideuoTheme {
                Surface(color = MaterialTheme.colorScheme.background) {
                    Column(
                        Modifier.fillMaxSize().padding(24.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        Text("Why HC Probe requests access", style = MaterialTheme.typography.headlineSmall)
                        Text(
                            "This development-only tool reads exercise sessions and heart-rate timestamps " +
                                "from Health Connect to verify that Paideuo can find locally stored workout data."
                        )
                        Text(
                            "Only counts, source package names, and first/last timestamps appear on screen. " +
                                "No individual heart-rate values are displayed, stored, or uploaded. " +
                                "The probe does not contact the Paideuo backend."
                        )
                        Button(onClick = ::finish) { Text("Close") }
                    }
                }
            }
        }
    }
}

private data class ProbeSummary(
    val heartRateRecords: Int,
    val heartRateSamples: Int,
    val exerciseSessions: Int,
    val earliest: Instant?,
    val latest: Instant?,
    val byOrigin: Map<String, Int>,
    val exerciseOrigins: Map<String, Int>,
    val pages: Int,
)

@Composable
private fun HealthConnectProbe() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val sdkStatus = remember {
        HealthConnectClient.getSdkStatus(context)
    }
    val client = remember(sdkStatus) {
        if (sdkStatus == HealthConnectClient.SDK_AVAILABLE) {
            HealthConnectClient.getOrCreate(context)
        } else null
    }
    var granted by remember { mutableStateOf<Set<String>>(emptySet()) }
    var startText by remember { mutableStateOf(KNOWN_START) }
    var endText by remember { mutableStateOf(KNOWN_END) }
    var summary by remember { mutableStateOf<ProbeSummary?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    val permissionsLauncher = rememberLauncherForActivityResult(
        PermissionController.createRequestPermissionResultContract()
    ) { grantedPermissions ->
        granted = grantedPermissions
        error = if (grantedPermissions.containsAll(readPermissions)) null
            else "Grant Heart rate and Exercise read permissions to run both queries."
    }

    LaunchedEffect(client) {
        if (client != null) {
            try {
                granted = client.permissionController.getGrantedPermissions()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (exception: Exception) {
                error = "Could not check permissions: ${exception.javaClass.simpleName}"
            }
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Health Connect probe", style = MaterialTheme.typography.headlineMedium)
        Text("Debug only · Read-only · No network upload", style = MaterialTheme.typography.bodySmall)
        Text(
            when (sdkStatus) {
                HealthConnectClient.SDK_AVAILABLE -> "Health Connect: available"
                HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED ->
                    "Health Connect: install or update provider"
                else -> "Health Connect: unavailable on this device"
            }
        )
        if (client != null) {
            Text(
                "Heart rate: ${if (HealthPermission.getReadPermission(HeartRateRecord::class) in granted) "granted" else "not granted"}" +
                    " · Exercise: ${if (HealthPermission.getReadPermission(ExerciseSessionRecord::class) in granted) "granted" else "not granted"}"
            )
            Button(
                enabled = !busy,
                onClick = { permissionsLauncher.launch(readPermissions) },
            ) { Text("Grant read access") }

            Text("Query UTC instants (end exclusive)")
            OutlinedTextField(
                value = startText,
                onValueChange = { startText = it },
                label = { Text("Start, ISO-8601 UTC") },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
            )
            OutlinedTextField(
                value = endText,
                onValueChange = { endText = it },
                label = { Text("End, ISO-8601 UTC") },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
            )
            Button(
                enabled = !busy,
                onClick = {
                    summary = null
                    error = null
                    val start = runCatching { Instant.parse(startText.trim()) }.getOrNull()
                    val end = runCatching { Instant.parse(endText.trim()) }.getOrNull()
                    if (start == null || end == null || !start.isBefore(end)) {
                        error = "Enter valid ISO-8601 instants with start before end."
                    } else {
                        busy = true
                        scope.launch {
                            try {
                                val current = client.permissionController.getGrantedPermissions()
                                granted = current
                                if (!current.containsAll(readPermissions)) {
                                    error = "Read access is missing or was revoked. Grant both permissions."
                                } else {
                                    summary = runProbe(client, start, end)
                                }
                            } catch (cancelled: CancellationException) {
                                throw cancelled
                            } catch (exception: Exception) {
                                error = "Read failed (${exception.javaClass.simpleName}). Check permissions and the time window."
                            } finally {
                                busy = false
                            }
                        }
                    }
                },
            ) { Text(if (busy) "Reading…" else "Run probe") }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        summary?.let { result ->
            Text("Heart-rate records: ${result.heartRateRecords}")
            Text("Heart-rate samples in window: ${result.heartRateSamples}")
            Text("Exercise sessions: ${result.exerciseSessions}")
            Text("Pages read: ${result.pages}")
            Text("First sample: ${result.earliest ?: "none"}")
            Text("Last sample: ${result.latest ?: "none"}")
            Text("Heart-rate samples by origin", style = MaterialTheme.typography.titleMedium)
            if (result.byOrigin.isEmpty()) Text("No samples found")
            result.byOrigin.toSortedMap().forEach { (origin, count) ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(origin, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                    Text(count.toString())
                }
            }
            Text("Exercise sessions by origin", style = MaterialTheme.typography.titleMedium)
            if (result.exerciseOrigins.isEmpty()) Text("No exercise sessions found")
            result.exerciseOrigins.toSortedMap().forEach { (origin, count) ->
                Text("$origin: $count", style = MaterialTheme.typography.bodySmall)
            }
        }
        Text(
            "Only metadata is displayed. This tool does not require a Paideuo account or send health data anywhere.",
            style = MaterialTheme.typography.bodySmall,
        )
    }
}

private suspend fun runProbe(
    client: HealthConnectClient,
    start: Instant,
    end: Instant,
): ProbeSummary {
    val filter = TimeRangeFilter.between(start, end)
    var token: String? = null
    var pages = 0
    var records = 0
    var samples = 0
    var earliest: Instant? = null
    var latest: Instant? = null
    val byOrigin = mutableMapOf<String, Int>()
    do {
        val page = client.readRecords(
            ReadRecordsRequest(
                recordType = HeartRateRecord::class,
                timeRangeFilter = filter,
                pageSize = 1000,
                pageToken = token,
            )
        )
        pages++
        records += page.records.size
        for (record in page.records) {
            val origin = record.metadata.dataOrigin.packageName
            for (sample in record.samples) {
                // Health Connect filters at the record level; count only samples in the requested window.
                if (sample.time.isBefore(start) || !sample.time.isBefore(end)) continue
                samples++
                byOrigin[origin] = (byOrigin[origin] ?: 0) + 1
                if (earliest == null || sample.time.isBefore(earliest)) earliest = sample.time
                if (latest == null || sample.time.isAfter(latest)) latest = sample.time
            }
        }
        token = page.pageToken
        check(pages <= 1000) { "Heart-rate pagination exceeded the diagnostic safety limit" }
    } while (!token.isNullOrEmpty())

    val exerciseOrigins = mutableMapOf<String, Int>()
    token = null
    do {
        val page = client.readRecords(
            ReadRecordsRequest(
                recordType = ExerciseSessionRecord::class,
                timeRangeFilter = filter,
                pageSize = 1000,
                pageToken = token,
            )
        )
        pages++
        for (record in page.records) {
            val origin = record.metadata.dataOrigin.packageName
            exerciseOrigins[origin] = (exerciseOrigins[origin] ?: 0) + 1
        }
        token = page.pageToken
        check(pages <= 2000) { "Exercise pagination exceeded the diagnostic safety limit" }
    } while (!token.isNullOrEmpty())

    return ProbeSummary(
        heartRateRecords = records,
        heartRateSamples = samples,
        exerciseSessions = exerciseOrigins.values.sum(),
        earliest = earliest,
        latest = latest,
        byOrigin = byOrigin,
        exerciseOrigins = exerciseOrigins,
        pages = pages,
    )
}
