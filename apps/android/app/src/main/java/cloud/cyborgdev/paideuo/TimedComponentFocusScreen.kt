package cloud.cyborgdev.paideuo

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import kotlinx.serialization.json.JsonObject

/** Pure projection of the existing Room-backed section clock. Does not advance or store a timer. */
internal data class FocusClock(
    val phase: String,
    val time: String,
    val description: String,
    val progress: Float?,
)

internal fun timedFocusClock(
    component: PrescriptionComponent,
    phases: List<WorkoutPhase>,
    elapsedMs: Long?,
): FocusClock {
    if (elapsedMs == null) return FocusClock(
        "READY", "00:00", "Start timer to begin", null,
    )
    val elapsed = elapsedMs.coerceAtLeast(0L)
    val current = phases.firstOrNull { elapsed / 1000 in it.start until it.end }
    if (current != null) {
        val remaining = (current.end * 1000 - elapsed).coerceAtLeast(0L)
        val phaseLength = (current.end - current.start) * 1000
        val label = current.modality?.titleLabel() ?: current.type.value.titleLabel()
        val detail = if (current.bout > 0) "$label · bout ${current.bout}" else label
        return FocusClock(
            label.uppercase(java.util.Locale.getDefault()),
            formatSeconds((remaining + 999) / 1000),
            detail,
            (1f - remaining.toFloat() / phaseLength).coerceIn(0f, 1f),
        )
    }
    if (phases.isNotEmpty()) {
        val finished = elapsed >= phases.last().end * 1000
        return FocusClock(
            if (finished) "TARGET REACHED" else "READY",
            if (finished) "00:00" else formatSeconds(phases.first().end - phases.first().start),
            if (finished) "All prescribed phases elapsed" else "Ready for first phase",
            if (finished) 1f else 0f,
        )
    }
    val duration = component.durationTargetMs
    if (duration != null && duration > 0L) {
        val remaining = (duration - elapsed).coerceAtLeast(0L)
        return FocusClock(
            if (remaining == 0L) "TARGET REACHED" else "TIME REMAINING",
            formatSeconds((remaining + 999) / 1000),
            "Elapsed · ${formatSeconds(elapsed / 1000)}",
            (elapsed.toFloat() / duration).coerceIn(0f, 1f),
        )
    }
    return FocusClock("ELAPSED", formatSeconds(elapsed / 1000), "Active component timer", null)
}

/**
 * A focused presentation of the current component and cue; the caller owns all actions.
 * Everything shown here derives from the same execution, section, and observation state as
 * the normal workout screen. Keeping this in the workout entry preserves Back and saved state.
 */
@Composable
internal fun TimedComponentFocusScreen(
    component: PrescriptionComponent,
    result: ComponentProgress,
    phases: List<WorkoutPhase>,
    sectionMs: Long?,
    active: Boolean,
    busy: Boolean,
    error: String?,
    observation: MeasurementPrompt?,
    observationDraft: ObservationDraft,
    onObservationDraft: (ObservationDraft) -> Unit,
    captured: Int,
    outstanding: Int,
    onMinimize: () -> Unit,
    onStart: () -> Unit,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onStop: () -> Unit,
    onComplete: () -> Unit,
    onDismissCue: () -> Unit,
    onSaveCue: (JsonObject) -> Unit,
    onHistory: () -> Unit,
    onEnterObservation: () -> Unit,
    canEnterObservation: Boolean,
    onSaveBenchmark: (BenchmarkResult, () -> Unit) -> Unit,
    onSaveActual: (ComponentProgress, () -> Unit) -> Unit,
) {
    BackHandler(onBack = onMinimize)
    val clock = timedFocusClock(component, phases, sectionMs)
    var instructionsOpen by rememberSaveable(component.key) { mutableStateOf(false) }
    var benchmarkOpen by rememberSaveable(component.key) { mutableStateOf(false) }
    var actualOpen by rememberSaveable(component.key) { mutableStateOf(false) }
    val benchmark = result.benchmark
    Column(Modifier.fillMaxSize().imePadding()) {
        PaideuoHeader("Minimize", onMinimize, showTrain = false)
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(top = 12.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            PaideuoTitle(
                component.name,
                if (component.isMobility) "Focused movement" else "Focused timer",
                if (active) "In progress" else "Workout paused",
                titleStyle = MaterialTheme.typography.headlineMedium,
            )
            PaideuoPanel(highlighted = true, bordered = false) {
                PaideuoStatus(if (active) clock.phase else "PAUSED", PaideuoIcon.Clock)
                Text(
                    clock.time,
                    style = MaterialTheme.typography.displayLarge.copy(
                        fontSize = 68.sp, lineHeight = 76.sp, fontFeatureSettings = "tnum",
                        fontWeight = FontWeight.SemiBold,
                    ),
                )
                Text(clock.description, color = MaterialTheme.colorScheme.onSurfaceVariant)
                clock.progress?.let { fraction -> PaideuoProgress({ fraction }) }
            }
            if (observation != null) {
                PaideuoPanel {
                    PaideuoStatus("Measurement cue")
                    Text("Log observation", style = MaterialTheme.typography.titleLarge)
                    val context = listOfNotNull(
                        observation.cue.bout?.let { "Bout $it" },
                        observation.cue.minute?.let { "Minute $it" },
                        formatSeconds(observation.elapsedSeconds),
                    ).joinToString(" · ")
                    Text(context, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                WorkoutObservationEntry(observation, busy, error, observationDraft, onObservationDraft, onSaveCue)
            } else {
                if (component.instructions.isNotBlank()) PaideuoPanel(bordered = false) {
                    Text("Instructions", style = MaterialTheme.typography.titleMedium)
                    Text(component.instructions,
                        maxLines = if (instructionsOpen) Int.MAX_VALUE else 3,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    WorkoutSecondaryButton(
                        if (instructionsOpen) "Less detail" else "More detail",
                        enabled = !busy,
                    ) { instructionsOpen = !instructionsOpen }
                }
                if (component.isAerobic && component.key != null) PaideuoPanel {
                    Text("Observations", style = MaterialTheme.typography.titleMedium)
                    Text("$captured saved · $outstanding outstanding",
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    WorkoutSecondaryButton("Enter observation", enabled = !busy && canEnterObservation, onClick = onEnterObservation)
                    WorkoutSecondaryButton("Observation history", enabled = !busy, onClick = onHistory)
                }
                if (component.samplingProtocol?.kind?.value == "cycling_benchmark") {
                    PaideuoPanel {
                        Text("Benchmark", style = MaterialTheme.typography.titleMedium)
                        Text(benchmark?.let {
                            "${it.bike} · ${it.targetRpm.targetNumber()} RPM target"
                        } ?: "Record bike setup and console results.")
                        WorkoutSecondaryButton(if (benchmarkOpen) "Hide benchmark" else "Record benchmark",
                            enabled = !busy) { benchmarkOpen = !benchmarkOpen }
                    }
                    if (benchmarkOpen) WorkoutBenchmarkEditor(
                        benchmark, sectionMs, busy,
                        onSave = { value -> onSaveBenchmark(value) { benchmarkOpen = false } },
                        onCancel = { benchmarkOpen = false },
                    )
                }
                if (component.isMobility) PaideuoPanel {
                    Text("Actual work", style = MaterialTheme.typography.titleMedium)
                    val summary = listOfNotNull(
                        result.durationMin?.let { "$it min" },
                        result.rounds?.let { "$it rounds" },
                    ).joinToString(" · ")
                    Text(summary.ifBlank { "No actual work recorded" },
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    WorkoutSecondaryButton(if (actualOpen) "Hide actuals" else "Record actual work",
                        enabled = !busy) { actualOpen = !actualOpen }
                    if (actualOpen) ComponentActualEditor(result, !busy, timed = true, aerobic = false,
                        estimatedMinutes = sectionMs?.div(60_000)) { value ->
                        WorkoutPrimaryButton("Save actual work", enabled = !busy && value != null) {
                            value?.let { onSaveActual(it) { actualOpen = false } }
                        }
                    }
                }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        }
        HorizontalDivider()
        Column(Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            when {
                !active -> {
                    WorkoutPrimaryButton("Resume workout", enabled = !busy,
                        icon = PaideuoIcon.Play, onClick = onResume)
                    if (observation != null) {
                        WorkoutSecondaryButton("Dismiss cue", enabled = !busy, onClick = onDismissCue)
                    }
                }
                observation != null -> {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        WorkoutSecondaryButton("Pause workout", enabled = !busy,
                            modifier = Modifier.weight(1f), icon = PaideuoIcon.Pause, onClick = onPause)
                        WorkoutSecondaryButton("Dismiss cue", enabled = !busy,
                            modifier = Modifier.weight(1f), onClick = onDismissCue)
                    }
                }
                sectionMs == null -> WorkoutPrimaryButton("Start timer", enabled = !busy,
                    icon = PaideuoIcon.Play, onClick = onStart)
                else -> {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        WorkoutSecondaryButton("Pause workout", enabled = !busy,
                            modifier = Modifier.weight(1f), icon = PaideuoIcon.Pause, onClick = onPause)
                        WorkoutSecondaryButton("Stop timer", enabled = !busy,
                            modifier = Modifier.weight(1f), onClick = onStop)
                    }
                    WorkoutPrimaryButton(if (component.isMobility) "Complete movement" else "Complete component",
                        enabled = !busy, icon = PaideuoIcon.Check, onClick = onComplete)
                }
            }
        }
    }
}
