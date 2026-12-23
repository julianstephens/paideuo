package cloud.cyborgdev.paideuo

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

internal fun V2TrainingDay.compactCycleLabel() =
    "Day ${day.toString().padStart(2, '0')}/${dayCount.toString().padStart(2, '0')} · $cycleName"

internal fun PrescriptionSnapshot.trainingMenuCopy(): String = buildString {
    appendLine(title)
    workoutDuration(plannedDurationMin, plannedDurationMax)?.let { appendLine(it) }
    if (description.isNotBlank()) appendLine(description)
    if (notes.isNotBlank()) appendLine(notes)
    components.forEachIndexed { index, component ->
        appendLine()
        appendLine("${index + 1}. ${component.name}${if (component.optional == true) " (optional)" else ""}")
        component.summary().takeIf { it.isNotBlank() }?.let { appendLine(it) }
        component.targets?.segments.orEmpty().forEach {
            val name = it.modality?.value?.titleLabel() ?: it.type.value.titleLabel()
            appendLine("$name · ${formatSeconds(it.durationSeconds)}")
        }
        if (component.instructions.isNotBlank()) appendLine(component.instructions)
        component.routine?.let { appendLine("${it.name} · Round ${it.round}") }
        component.samplingProtocol?.let {
            appendLine("Protocol: ${it.kind.value.titleLabel()}")
            it.requiredCueMeasurements.orEmpty().forEach { cue -> appendLine("Record ${cue.value} at reached cues") }
        }
        component.targets?.requiredMeasurements.orEmpty().forEach {
            appendLine("Record: ${measurementRequirementLabel(it.value)}")
        }
    }
}.trim()

@Composable
internal fun SessionDetailScreen(
    date: LocalDate,
    workout: CachedWorkout?,
    execution: WorkoutExecution?,
    context: V2TrainingDay?,
    offline: Boolean,
    busy: Boolean,
    error: String?,
    otherOpen: Boolean,
    onBack: () -> Unit,
    onStart: () -> Unit,
    onReview: () -> Unit,
    onSync: () -> Unit,
    onRefresh: () -> Unit,
    onReleaseDownload: () -> Unit,
    elapsedMs: Long? = null,
) {
    val prescription = remember(execution?.prescriptionJson, workout?.prescriptionJson) {
        execution?.prescription ?: workout?.prescriptionOrNull()
    }
    val pending = execution?.state == ExecutionState.finished
    val synced = execution?.state == ExecutionState.synced
    val running = execution?.state in listOf(ExecutionState.active, ExecutionState.paused)
    val finished = pending || synced
    val cachedStart = workout?.canStartFromCache() == true
    val canStart = workout?.status == "planned" && (cachedStart || (!offline && workout.canStartOnline())) && !otherOpen
    val progress = execution?.progress
    val binding = remember(workout?.v2BindingJson, execution?.progressJson) {
        progress?.v2Runtime ?: runCatching { workout?.downloadedV2Binding() }.getOrNull()
    }
    var showPrescription by rememberSaveable { mutableStateOf(false) }
    var confirmRelease by rememberSaveable { mutableStateOf(false) }
    val clipboard = LocalContext.current.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val day = date.format(DateTimeFormatter.ofPattern("EEEE, MMMM d"))
    val subtitle = listOfNotNull(day, context?.let { "Day ${it.day} of ${it.dayCount}" }).joinToString(" · ")
    val elapsed = elapsedMs ?: execution?.elapsedMs
    val completed = prescription?.components?.indices?.count { progress?.component(it)?.status == ComponentStatus.Complete } ?: 0
    val count = prescription?.components?.size ?: 0
    val fraction = if (count > 0) completed.toFloat() / count else 0f
    if (confirmRelease) AlertDialog(
        onDismissRequest = { confirmRelease = false },
        title = { Text("Release downloaded workout?") },
        text = { Text("This removes the unused prescription from this device so the schedule can be revised. It does not complete or cancel a workout.") },
        confirmButton = {
            TextButton(onClick = {
                confirmRelease = false
                onReleaseDownload()
            }) { Text("Release download") }
        },
        dismissButton = { TextButton(onClick = { confirmRelease = false }) { Text("Keep download") } },
    )
    if (showPrescription && prescription != null) AlertDialog(
        onDismissRequest = { showPrescription = false },
        title = { Text("Review prescription") },
        text = {
            Text(prescription.trainingMenuCopy(), Modifier.heightIn(max = 400.dp).verticalScroll(rememberScrollState()),
                style = MaterialTheme.typography.bodyMedium)
        },
        confirmButton = {
            TextButton(onClick = {
                clipboard.setPrimaryClip(ClipData.newPlainText("Training prescription", prescription.trainingMenuCopy()))
                showPrescription = false
            }) { Text("Copy prescription") }
        },
        dismissButton = {
            TextButton(onClick = { showPrescription = false; onReview() }) { Text("Full details") }
        },
    )
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding().padding(horizontal = 20.dp)) {
        PaideuoScreen(
            header = { PaideuoHeader() },
            contentSpacing = 10.dp,
            footer = {
                when {
                    pending -> WorkoutPrimaryButton(if (busy) "Syncing…" else "Retry sync", !busy && !offline, onClick = onSync)
                    synced -> WorkoutPrimaryButton("View results", !busy, onClick = onReview)
                    running -> WorkoutPrimaryButton(if (progress?.reviewing == true) "Review workout" else "Resume workout", !busy, PaideuoIcon.Play, onClick = onStart)
                    canStart -> WorkoutPrimaryButton(if (cachedStart) "Start workout" else "Download & start", !busy, PaideuoIcon.Play, onClick = onStart)
                    else -> WorkoutSecondaryButton("Refresh schedule", !busy && !offline, onClick = onRefresh)
                }
            },
        ) {
            androidx.compose.material3.TextButton(onClick = onBack, contentPadding = PaddingValues(0.dp)) {
                PaideuoGlyph(PaideuoIcon.Back)
                Text("TRAINING MENU", Modifier.padding(start = 6.dp))
            }
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(if (finished) "Workout finished" else "Session detail", style = MaterialTheme.typography.headlineLarge)
                Text(subtitle, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (offline && !finished) PaideuoPanel {
                PaideuoStatus("Offline mode")
                Text(if (running || canStart) "Your workout is on this device. Results sync when you reconnect."
                    else "Connect to download this workout before starting.")
            }
            if (prescription == null) {
                Text("Workout unavailable. Refresh the schedule to try again.")
            } else {
                val duration = if (running || finished) elapsed?.let { "${it / 60_000} min" + if (running) " elapsed" else "" }
                    else listOfNotNull(workoutDuration(prescription.plannedDurationMin, prescription.plannedDurationMax),
                        "$count components").joinToString(" · ")
                HighlightedWorkoutCard(prescription.title, prescription.sessionType.value, duration,
                    when {
                        pending -> "Saved to device"
                        synced -> "Completed"
                        running -> "In progress"
                        canStart -> "Ready to train"
                        else -> "Scheduled workout"
                    }, if (finished) PaideuoIcon.Check else if (running) PaideuoIcon.Play else PaideuoIcon.Clock) {
                    if (running) {
                        Row {
                            Text("$completed of $count components completed", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                            Text("${(fraction * 100).toInt()}%", style = MaterialTheme.typography.bodySmall)
                        }
                        PaideuoProgress({ fraction })
                    } else if (finished) {
                        progress?.sessionRpe?.let { Text("Session RPE ${it.targetNumber()}") }
                    }
                }
                if (cachedStart && binding != null && !busy && execution == null && !offline) {
                    androidx.compose.material3.TextButton(onClick = { confirmRelease = true }) {
                        Text("Release download for schedule changes")
                    }
                }
                if (pending) PaideuoPanel {
                    PaideuoStatus("Waiting to sync", PaideuoIcon.Clock)
                    Text("Your workout is saved locally. Reconnecting will sync it automatically.")
                }
                if (synced) PaideuoPanel {
                    PaideuoStatus("Synced", PaideuoIcon.Check)
                    progress?.v2AcknowledgedAtMs?.let {
                        Text("Last sync · " + java.time.Instant.ofEpochMilli(it).atZone(java.time.ZoneId.systemDefault())
                            .format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT)))
                    }
                    progress?.v2ReceiptId?.let { Text("Receipt · $it", style = MaterialTheme.typography.bodySmall) }
                }
                Text(if (finished) "Workout results" else "Session breakdown", style = MaterialTheme.typography.titleLarge)
                prescription.components.forEachIndexed { index, component ->
                    val result = progress?.component(index)
                    val status = when {
                        result?.status == ComponentStatus.Complete -> "Completed"
                        result?.status == ComponentStatus.Skipped -> "Skipped"
                        running && progress?.selected == index -> "In progress"
                        else -> null
                    }
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = MaterialTheme.shapes.medium,
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            WorkoutTile(component.classification?.value)
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(component.name, style = MaterialTheme.typography.titleMedium)
                                val actual = result?.durationMin?.let { "$it min" }
                                val details = listOfNotNull(status, actual ?: component.summary(compact = true)
                                    .takeIf { it.isNotBlank() && !finished && status != "Completed" }
                                    ?.let { if (running && status == "In progress") "$it target" else it })
                                if (details.isNotEmpty()) Text(details.joinToString(" · "), color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    style = MaterialTheme.typography.bodySmall)
                                if (result != null && result.sets.isNotEmpty()) Text("${result.sets.size} sets recorded", style = MaterialTheme.typography.bodySmall)
                            }
                            if (!finished) Text(if (component.optional == true) "Optional" else "Guided",
                                style = MaterialTheme.typography.labelSmall, color = PaideuoPale)
                            else if (result?.status == ComponentStatus.Complete) PaideuoGlyph(PaideuoIcon.Check, tint = PaideuoMint)
                        }
                    }
                }
                if (finished) {
                    WorkoutSecondaryButton("View results", onClick = onReview)
                } else {
                    WorkoutSecondaryButton("Review & copy prescription") { showPrescription = true }
                    val tracks = context?.tracks ?: binding?.published?.members?.map { it.trackKey }?.distinct().orEmpty()
                    val versions = binding?.published?.members?.map { "v${it.prescriptionVersion}" }?.distinct().orEmpty()
                    val labels = listOfNotNull(context?.cycleName, tracks.joinToString(", ").takeIf { it.isNotBlank() })
                    val meta = listOfNotNull(context?.compactCycleLabel()?.substringBefore(" · "),
                        versions.joinToString(", ").takeIf { it.isNotBlank() }?.let { "Published prescription $it" })
                    if (labels.isNotEmpty() || meta.isNotEmpty()) PaideuoPanel {
                        if (labels.isNotEmpty()) Text(labels.joinToString(" · "), style = MaterialTheme.typography.titleMedium)
                        if (meta.isNotEmpty()) Text(meta.joinToString(" · "), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (otherOpen && !running) Text("Finish the open workout before starting another.")
                    if (!canStart && !running && !otherOpen) Text("Refresh the schedule to download authorized training.")
                }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }
}

