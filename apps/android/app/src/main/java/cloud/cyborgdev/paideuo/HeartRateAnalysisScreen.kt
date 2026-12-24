package cloud.cyborgdev.paideuo

import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import retrofit2.HttpException

/** Uses the same selected recording GET that powers the web trace. */
@Composable
internal fun HeartRateAnalysisScreen(
    log: TrainingLog,
    ownerId: String,
    sessionId: String,
    onBack: () -> Unit,
    onSync: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var recording by remember(ownerId, sessionId) { mutableStateOf<HeartRecording?>(null) }
    var ranges by remember(ownerId, sessionId) { mutableStateOf<HeartRangeState?>(null) }
    var loading by remember(ownerId, sessionId) { mutableStateOf(true) }
    var saving by remember(ownerId, sessionId) { mutableStateOf(false) }
    var editing by remember(ownerId, sessionId) { mutableStateOf(false) }
    var error by remember(ownerId, sessionId) { mutableStateOf<String?>(null) }
    var rangesError by remember(ownerId, sessionId) { mutableStateOf<String?>(null) }
    var sourceIndex by remember(ownerId, sessionId) { mutableIntStateOf(0) }
    var details by remember(ownerId, sessionId) { mutableStateOf(false) }

    suspend fun refresh() {
        try {
            error = null
            rangesError = null
            val fetched = HeartRecording.from(log.heartRateRecording(ownerId, sessionId))
            recording = fetched
            sourceIndex = sourceIndex.coerceIn(0, (fetched.sources.size - 1).coerceAtLeast(0))
            if (!sessionId.startsWith("v2-runtime:")) try {
                ranges = HeartRangeState.from(log.componentRanges(ownerId, sessionId))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                ranges = null
                rangesError = (failure as? HttpException)?.paideuoMessage()
                    ?: "Could not load component attribution. Retry."
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            recording = null
            ranges = null
            error = (failure as? HttpException)?.paideuoMessage()
                ?: "Could not load the saved recording. Check connection and retry."
        } finally {
            loading = false
        }
    }
    LaunchedEffect(ownerId, sessionId) { loading = true; refresh() }
    fun submit(action: String, values: List<HeartRange> = emptyList()) {
        val snapshot = ranges ?: return
        if (saving) return
        saving = true
        scope.launch {
            try {
                rangesError = null
                // The backend rejects obsolete revisions and recording windows with HTTP 409.
                ranges = HeartRangeState.from(
                    log.saveComponentRanges(ownerId, sessionId, snapshot.request(action, values)))
                editing = false
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                rangesError = if ((failure as? HttpException)?.code() == 409)
                    "Recording or ranges changed. Reload before editing; your changes were not saved."
                else (failure as? HttpException)?.paideuoMessage()
                    ?: "Could not save component ranges. No workout timing was modified."
            } finally { saving = false }
        }
    }

    val current = recording
    PaideuoScreen(
        header = { PaideuoHeader("Workout", onBack, enabled = !saving) },
        footer = { WorkoutSecondaryButton("Return to workout", enabled = !saving, onClick = onBack) },
    ) {
        PaideuoTitle("Workout heart rate", "Completed · recording",
            "Inspect the recording and its workout component windows")
        if (loading) CircularProgressIndicator()
        if (current != null) {
            if (current.stale) PaideuoPanel {
                Text("Recording belongs to an earlier workout time window.",
                    color = MaterialTheme.colorScheme.error)
                Text("Resynchronize heart rate before editing component ranges.")
            }
            if (current.sources.isEmpty()) PaideuoPanel {
                Text("The saved recording has no readable sources.")
            } else {
                val source = current.selected(sourceIndex) ?: current.sources.first()
                if (current.sources.size > 1) PaideuoPanel {
                    Text("Recording source", style = MaterialTheme.typography.titleMedium)
                    current.sources.forEachIndexed { index, item ->
                        PaideuoChoice("${item.label} · ${item.samples.size} samples",
                            sourceIndex == index, !saving, Modifier.fillMaxWidth()) { sourceIndex = index }
                    }
                    Text("Sources are compared independently; samples are not merged.",
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                val summary = heartStats(source.samples, current.start, current.stop)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    PaideuoPanel(Modifier.weight(1f)) {
                        Text("Average", color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(summary?.first?.let { "$it BPM" } ?: "—",
                            style = MaterialTheme.typography.titleLarge)
                    }
                    PaideuoPanel(Modifier.weight(1f)) {
                        Text("Peak", color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(summary?.second?.let { "$it BPM" } ?: "—",
                            style = MaterialTheme.typography.titleLarge)
                    }
                }
                HeartRateTimeline(current, source)
                ranges?.let { state ->
                    PaideuoPanel {
                        Text("By component", style = MaterialTheme.typography.titleMedium)
                        when {
                            !state.matches(current) ->
                                Text("Attribution belongs to a different recording. Reload or resync before editing.")
                            state.stale ->
                                Text("Saved custom ranges are stale; they are not applied to these samples.")
                            else -> {
                                state.ranges.forEach { range ->
                                    val name = state.components.find { it.key == range.componentKey }?.name
                                        ?: range.componentKey
                                    val stats = heartStats(source.samples, current.start + range.startOffsetMs,
                                        current.start + range.endOffsetMs)
                                    Text("$name · ${formatHeartOffset(range.startOffsetMs)}–${formatHeartOffset(range.endOffsetMs)}")
                                    Text(stats?.let { "${it.first} average · ${it.second} peak BPM" }
                                        ?: "No measured samples in this window",
                                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                if (state.ranges.isEmpty()) {
                                    Text("No custom component ranges. The workout timer is unchanged.")
                                }
                            }
                        }
                        if (state.stale && state.revision != null && state.current && state.matches(current) &&
                            !current.stale) {
                            Text("The prior custom ranges use an earlier recording basis.")
                            WorkoutSecondaryButton("Reset stale custom ranges", enabled = !saving) {
                                submit("reset")
                            }
                        }
                        if (state.editable(current)) {
                            WorkoutSecondaryButton(if (editing) "Hide editor" else "Edit component ranges",
                                enabled = !saving) { editing = !editing }
                        } else {
                            Text("Range editing requires a current recording and matching timing basis.",
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    if (editing && state.editable(current)) {
                        HeartRateRangeEditor(state, saving, rangesError,
                            onSave = { submit("save", it) },
                            onReset = { submit("reset") },
                            onCancel = { editing = false })
                    }
                }
            }
            PaideuoPanel {
                Text("Recording details", style = MaterialTheme.typography.titleMedium)
                Text("Provider: ${current.provider}")
                Text("Duration: ${formatHeartOffset(current.duration)}")
                WorkoutSecondaryButton(if (details) "Hide source details" else "View source details",
                    enabled = !saving) { details = !details }
                if (details) current.sources.forEach {
                    Text("${it.label}: ${it.samples.size} samples")
                }
            }
        }
        rangesError?.takeIf { !editing }?.let { LogStatus(it, error = true) }
        error?.let { LogStatus(it, error = true) }
        WorkoutSecondaryButton("Reload recording and ranges", enabled = !loading && !saving) {
            loading = true
            editing = false
            scope.launch { refresh() }
        }
        WorkoutSecondaryButton(if (sessionId.startsWith("v2-runtime:")) "Import heart rate from Health Connect" else "Heart-rate sync and import", enabled = !saving, onClick = onSync)
    }
}
