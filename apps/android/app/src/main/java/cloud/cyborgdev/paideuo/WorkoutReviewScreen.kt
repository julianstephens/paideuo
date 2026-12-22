package cloud.cyborgdev.paideuo

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

@Composable
internal fun WorkoutReviewScreen(
    execution: WorkoutExecution,
    progress: WorkoutProgress,
    action: ExecutionActionState?,
    planner: PlannerViewModel,
    onBack: () -> Unit,
) {
    val editing = progress.reviewing
    val finished = execution.state == ExecutionState.finished || execution.state == ExecutionState.synced
    var confirmReplace by rememberSaveable(execution.id) { mutableStateOf(false) }
    val busy = action?.busy == true
    val schedule by planner.schedule.collectAsStateWithLifecycle()
    val close: () -> Unit = if (editing) ({ planner.leaveReview(execution) }) else onBack
    BackHandler { if (!busy) close() }
    var data by remember(execution.id, editing) { mutableStateOf<WorkoutReviewData?>(null) }
    var failed by remember(execution.id, editing) { mutableStateOf(false) }
    var attempt by remember(execution.id, editing) { mutableStateOf(0) }
    LaunchedEffect(execution.id, editing, attempt) {
        failed = false
        try {
            data = planner.reviewData(execution)
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            failed = true
        }
    }
    val scroll = key(execution.id, editing) { rememberScrollState() }
    val header: @Composable () -> Unit = {
        PaideuoHeader(if (editing && !finished) "Workout" else "Overview", close, enabled = !busy)
    }
    val summary: @Composable () -> Unit = {
        val pendingNative = execution.isV2Runtime && execution.state == ExecutionState.finished && !editing
        WorkoutScreenTitle(if (editing) "Finish workout" else if (pendingNative) "Workout finished" else "Workout results",
            if (editing) "Completion review" else if (pendingNative) "Pending sync" else "Training log", execution.prescription.title)
        PaideuoPanel(highlighted = true) {
            val prescription = execution.prescription
            val targetSets = prescription.components.sumOf { if (it.isStrength) it.setTarget ?: 0 else 0 }
            val recordedSets = prescription.components.indices.sumOf { progress.component(it).sets.size }
            Text("Session summary", style = MaterialTheme.typography.titleLarge)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically) {
                Text("${execution.elapsedMs / 60_000} min", style = MaterialTheme.typography.headlineMedium)
                Text(if (targetSets > 0) "$recordedSets of $targetSets sets" else "$recordedSets sets",
                    style = MaterialTheme.typography.titleLarge)
            }
            if (editing) Text("Review incomplete exercises before saving.",
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (prescription.exceedsPlannedDuration(execution.elapsedMs)) {
                Text("Active time exceeds the planned duration.", style = MaterialTheme.typography.bodySmall)
            }
            if (!editing) {
                Text(when {
                    execution.needsStrengthSetSync -> "Workout synced · Set details ready to sync"
                    execution.state == ExecutionState.synced -> "Synced"
                    busy -> "Syncing workout…"
                    else -> "Saved on this device · Not synced"
                }, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (execution.isV2Runtime && execution.state == ExecutionState.synced) {
                    progress.v2ReceiptId?.let { Text("Accepted receipt · $it", style = MaterialTheme.typography.bodySmall) }
                    progress.v2AcknowledgedAtMs?.let {
                        Text("Last sync · " + java.time.Instant.ofEpochMilli(it).atZone(java.time.ZoneId.systemDefault())
                            .format(java.time.format.DateTimeFormatter.ofLocalizedDateTime(java.time.format.FormatStyle.SHORT)),
                            style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
        if (pendingNative) PaideuoPanel {
            Text("Synchronization", style = MaterialTheme.typography.titleLarge)
            Text("1 completion awaiting receipt.")
            Text("Sync automatically when a connection returns. Retrying sends the original completion, not a replacement.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (finished && !editing) {
            if (progress.conflictRevision != null) {
                Text("This session changed on Paideuo. Your local measurements are saved.")
                WorkoutSecondaryButton("Review sync conflict", enabled = !busy) { confirmReplace = true }
            } else if (execution.state == ExecutionState.finished || execution.needsStrengthSetSync) {
                val syncLabel = when {
                    busy -> "Syncing…"
                    execution.needsStrengthSetSync -> "Sync set details"
                    pendingNative -> "Retry synchronization"
                    else -> "Retry sync"
                }
                WorkoutPrimaryButton(syncLabel, !busy && !(pendingNative && schedule.offline)) {
                    planner.syncWorkout(execution)
                }
            }
            if (!execution.isV2Runtime) WorkoutSecondaryButton("Edit workout results", enabled = !busy) { planner.beginReview(execution) }
        }
        if (confirmReplace) {
            AlertDialog(
                onDismissRequest = { confirmReplace = false },
                title = { Text("Use this device’s results?") },
                text = {
                    Text(if (progress.remoteCompleted) {
                        "The next sync will replace the workout results currently on Paideuo with the results shown here."
                    } else {
                        "The next sync will save the results shown here against the updated Paideuo session."
                    })
                },
                confirmButton = {
                    TextButton(onClick = {
                        planner.acceptSyncConflict(execution)
                        confirmReplace = false
                    }) { Text("Use local results") }
                },
                dismissButton = { TextButton(onClick = { confirmReplace = false }) { Text("Cancel") } },
            )
        }
        action?.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    }
    val loaded = data
    when {
        loaded != null -> key(execution.id, editing) {
            ReviewResults(execution, progress, loaded, editing, busy, header, summary, scroll) {
                planner.saveReview(execution, it)
            }
        }
        else -> PaideuoScreen(header = header, scroll = scroll) {
            summary()
            if (failed) {
                Text("Could not load recorded work.", color = MaterialTheme.colorScheme.error)
                WorkoutSecondaryButton("Retry") { attempt++ }
            } else CircularProgressIndicator()
        }
    }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun ReviewResults(
    execution: WorkoutExecution,
    progress: WorkoutProgress,
    data: WorkoutReviewData,
    editing: Boolean,
    busy: Boolean,
    header: @Composable () -> Unit,
    summary: @Composable () -> Unit,
    scroll: androidx.compose.foundation.ScrollState,
    onSave: (WorkoutReviewEdits) -> Unit,
) {
    val components = remember(execution.prescriptionJson) { execution.prescription.components }
    val pending = components.indices.filter { progress.component(it).status == ComponentStatus.Pending }
    var skipped by rememberSaveable { mutableStateOf(arrayListOf<Int>()) }
    var notes by rememberSaveable { mutableStateOf(progress.notes) }
    var sessionRpe by rememberSaveable { mutableStateOf(progress.sessionRpe) }
    var showDetails by rememberSaveable { mutableStateOf(false) }
    val sets = remember { mutableStateMapOf<Pair<Int, Int>, StrengthSet?>() }
    val samples = remember { mutableStateMapOf<String, JsonObject?>() }
    val actuals = remember { mutableStateMapOf<Int, ComponentProgress?>() }
    var deletedSets by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
    var deletedSamples by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
    var confirmedShortSets by rememberSaveable { mutableStateOf(arrayListOf<Int>()) }
    val shortStrength = components.indices.filter { index ->
        val component = components[index]
        val result = progress.component(index)
        val remainingRecorded = result.records.count { "$index:${it.id}" !in deletedSets }
        component.isStrength && result.status != ComponentStatus.Skipped && index !in skipped &&
            (component.setTarget ?: 0L) > remainingRecorded.toLong()
    }
    val now = data.now
    var unavailable by remember(execution.id, editing) { mutableStateOf(progress.unavailableMeasurements.orEmpty()) }
    val reviewedComponents = components.indices.associateWith { position ->
        val original = progress.component(position)
        val entries = original.records.zip(original.sets).mapIndexedNotNull { ordinal, (record, set) ->
            if ("$position:${record.id}" in deletedSets) null else record to (sets[position to ordinal] ?: set)
        }
        (actuals[position] ?: original).withSets(entries)
    }
    val reviewedSamples = data.measurements.filter { it.id !in deletedSamples }.map { event ->
        event.copy(payload = samples[event.id] ?: event.payload)
    }
    val evaluation = runCatching { execution.reviewCompleteness(reviewedComponents, sessionRpe, data.copy(measurements = reviewedSamples), unavailable) }.getOrNull()
    val missing = evaluation?.missing.orEmpty()
    PaideuoScreen(
        header = header,
        scroll = scroll,
        contentSpacing = 18.dp,
        footer = if (editing) ({
            val valid = sets.values.none { it == null } && samples.values.none { it == null } &&
                actuals.values.none { it == null }
            WorkoutPrimaryButton("Save completed workout", !busy && valid &&
                pending.all { it in skipped } && shortStrength.all { it in confirmedShortSets },
                icon = PaideuoIcon.Check) {
                val results = components.indices.associateWith { position ->
                    val original = progress.component(position)
                    val entries = original.records.zip(original.sets).mapIndexedNotNull { ordinal, (record, set) ->
                        if ("$position:${record.id}" in deletedSets) null else record to (sets[position to ordinal] ?: set)
                    }
                    (actuals[position] ?: original).withSets(entries).copy(
                        status = if (position in skipped) ComponentStatus.Skipped else original.status,
                    )
                }
                val corrections = samples.mapNotNull { (id, value) ->
                    value?.takeIf { updated -> data.measurements.any { it.id == id && it.payload != updated } }
                        ?.let { id to it }
                }.toMap()
                onSave(WorkoutReviewEdits(results, notes, corrections, deletedSamples.toSet(), sessionRpe,
                    evaluation?.let { result ->
                        val reconciled = reconcileUnavailable(unavailable, result)
                        if (reconciled.isEmpty() && progress.unavailableMeasurements == null && unavailable.isEmpty()) null else reconciled
                    } ?: progress.unavailableMeasurements))
            }
        }) else null,
    ) {
        summary()
        if (evaluation == null) Text("Measurement coverage cannot be evaluated until the recording is valid.", style = MaterialTheme.typography.bodySmall)
        if (evaluation?.indeterminate?.isNotEmpty() == true) PaideuoPanel {
            Text("Unknown measurement eligibility", style = MaterialTheme.typography.titleMedium)
            Text("Actual duration is unknown for " + components.filter { it.key in evaluation.indeterminate }.joinToString { it.name } + ". No missing cues are inferred.")
        }
        if (missing.isNotEmpty()) PaideuoPanel {
            Text("Missing required measurements", style = MaterialTheme.typography.titleMedium)
            missing.forEach { outcome ->
                val acknowledged = unavailable.any { it.reference == outcome.reference }
                Text(outcome.label, style = MaterialTheme.typography.bodyMedium)
                if (editing) WorkoutSecondaryButton(
                    if (acknowledged) "Unavailable · Undo" else "Cannot recover measurement",
                    enabled = !busy,
                ) {
                    unavailable = if (acknowledged) unavailable.filter { it.reference != outcome.reference }
                        else unavailable + UnavailableOutcome(outcome.reference, "Not recorded; cannot recover")
                } else Text(if (acknowledged) "Confirmed unavailable" else "Missing", style = MaterialTheme.typography.bodySmall)
            }
            Text("Use the existing result editors to record recoverable values. Missing outcomes do not block saving.")
        }
        PaideuoPanel {
            PaideuoStatus("Components")
            components.forEachIndexed { position, component ->
                val recorded = progress.component(position)
                val count = recorded.sets.size
                val target = component.setTarget
                val left = if (component.isStrength) (target?.minus(count) ?: 0L).coerceAtLeast(0L) else 0L
                val label = when {
                    position in skipped || recorded.status == ComponentStatus.Skipped -> "skipped"
                    left > 0L && recorded.status == ComponentStatus.Complete -> "partial"
                    recorded.status == ComponentStatus.Complete -> "complete"
                    else -> "unfinished"
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Column(Modifier.weight(1f)) {
                        Text(component.name, style = MaterialTheme.typography.bodyMedium)
                        if (component.isStrength) {
                            val loads = distinctRecordedLoads(recorded.sets)
                            if (loads.isNotEmpty()) Text("Recorded loads · " +
                                loads.take(4).joinToString(" · ") +
                                if (loads.size > 4) " · +${loads.size - 4} more" else "",
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    Text(if (target != null) "$count/$target sets · $label" else label,
                        color = if (left > 0L) MaterialTheme.colorScheme.tertiary
                            else MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodySmall)
                }
                if (editing && position in shortStrength) {
                    WorkoutSecondaryButton(
                        if (position in confirmedShortSets) "Remaining sets acknowledged" else
                            "Mark remaining sets unperformed",
                        enabled = !busy,
                    ) {
                        val accepted = position in confirmedShortSets
                        confirmedShortSets = ArrayList(if (accepted) confirmedShortSets - position
                            else confirmedShortSets + position)
                    }
                }
            }
        }
        PaideuoPanel {
            Text("Session effort", style = MaterialTheme.typography.titleLarge)
            if (editing) {
                androidx.compose.foundation.layout.FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                    verticalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    (1..10).forEach { effort ->
                        PaideuoChoice("RPE $effort", sessionRpe == effort.toDouble(), !busy) {
                            sessionRpe = if (sessionRpe == effort.toDouble()) null else effort.toDouble()
                        }
                    }
                }
            } else Text(sessionRpe?.let { "RPE ${it.targetNumber()}" } ?: "Not recorded")
        }
        PaideuoPanel {
            Text("Completion notes", style = MaterialTheme.typography.titleLarge)
            if (editing) OutlinedTextField(
                value = notes, onValueChange = { notes = it.take(10_000) },
                modifier = Modifier.fillMaxWidth(), enabled = !busy, minLines = 2,
                placeholder = { Text("Optional notes about the session") },
            ) else Text(notes.ifBlank { "No completion notes" })
        }
        WorkoutSecondaryButton(if (showDetails) "Hide detailed review" else "Edit individual results",
            enabled = !busy) { showDetails = !showDetails }
        if (showDetails) {
        if (editing && pending.any { it !in skipped }) {
            Text("Skipping an unfinished component is different from leaving prescribed sets unperformed.",
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            WorkoutSecondaryButton("Skip all unfinished components", enabled = !busy) {
                skipped = ArrayList(pending)
            }
        }
        components.forEachIndexed { position, component ->
            val result = progress.component(position)
            val status = when {
                position in skipped || result.status == ComponentStatus.Skipped -> "Skipped"
                result.status == ComponentStatus.Complete -> "Completed"
                !editing -> null
                else -> "Unfinished"
            }
            val sections = data.sections.filter { it.componentPosition(components) == position }
            val measurements = data.measurements.filter {
                component.key != null && (it.payload as? JsonObject)?.field("componentKey") == component.key
            }
            PaideuoPanel {
                Text(component.name, style = MaterialTheme.typography.titleMedium)
                status?.let { Text(it, color = PaideuoPale) }
                if (component.isStrength) {
                    val planned = component.setTarget
                    val remaining = planned?.let { (it - result.sets.size).coerceAtLeast(0) } ?: 0
                    if (remaining > 0 && result.status != ComponentStatus.Skipped &&
                        position !in skipped
                    ) {
                        Text("$remaining prescribed sets not performed · recorded sets are preserved",
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                if (editing && position in shortStrength) {
                    val accepted = position in confirmedShortSets
                    WorkoutSecondaryButton(
                        if (accepted) "Confirmed · Leave unperformed sets" else "Confirm unperformed sets",
                        enabled = !busy,
                    ) {
                        confirmedShortSets = ArrayList(if (accepted) confirmedShortSets - position
                            else confirmedShortSets + position)
                    }
                }
                SectionDuration(sections, execution, now)
                if (editing) {
                    ComponentActualEditor(result, !busy, component.explicitTimer, component.isAerobic,
                        sections.recordedMinutes(execution, now)) { draft ->
                        LaunchedEffect(draft) { actuals[position] = draft }
                    }
                } else {
                    result.durationMin?.let { Text("Recorded duration · $it min") }
                    result.rounds?.let { Text("Rounds · $it") }
                    result.rpe?.let { Text("Component RPE · ${it.targetNumber()}") }
                    if (result.notes.isNotBlank()) Text(result.notes)
                }
                result.benchmark?.let { benchmark ->
                    PaideuoPanel(bordered = false) {
                        Text("Benchmark result", style = MaterialTheme.typography.titleMedium)
                        Text("${benchmark.bike} · resistance ${benchmark.resistance.targetNumber()} · target ${benchmark.targetRpm.targetNumber()} RPM")
                        benchmark.durationSeconds?.let { Text("Duration · ${formatSeconds(it)}") }
                        benchmark.consoleWatts?.let { Text("Console power · ${it.targetNumber()} W") }
                        benchmark.consoleRpm?.let { Text("Console cadence · ${it.targetNumber()} RPM") }
                        benchmark.effort?.let { Text("Benchmark RPE · ${it.targetNumber()}") }
                    }
                }
                result.sets.forEachIndexed { ordinal, original ->
                    val record = result.records[ordinal]
                    val token = "$position:${record.id}"
                    val deleted = token in deletedSets
                    Text("Set ${record.ordinal + 1}", style = MaterialTheme.typography.labelLarge)
                    if (editing) {
                        if (!deleted) key(position, record.id) {
                            StrengthSetEditor(original, enabled = !busy, onDraft = { sets[position to ordinal] = it })
                        }
                        TextButton(enabled = !busy, onClick = {
                            deletedSets = ArrayList(if (deleted) deletedSets - token else deletedSets + token)
                            if (!deleted) sets.remove(position to ordinal)
                        }) { Text(if (deleted) "Undo set deletion" else "Delete set") }
                    } else {
                        val recorded = listOfNotNull(
                            original.load?.let { "${it.targetNumber()} ${original.unit.orEmpty()}".trim() },
                            original.reps?.let { "$it reps" },
                            original.rpe?.let { "RPE ${it.targetNumber()}" },
                        ).joinToString(" · ")
                        Text(recorded.ifBlank { "Set logged" })
                        if (original.notes.isNotBlank()) Text(original.notes,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                if (measurements.isNotEmpty()) {
                    Text("Saved observations", style = MaterialTheme.typography.titleMedium)
                }
                measurements.forEach { sample ->
                    key(sample.id) {
                        val deleted = sample.id in deletedSamples
                        if (!deleted) ReviewSample(sample, editing, busy) { samples[sample.id] = it }
                        if (editing) TextButton(enabled = !busy, onClick = {
                            deletedSamples = ArrayList(if (deleted) deletedSamples - sample.id else deletedSamples + sample.id)
                            if (!deleted) samples.remove(sample.id)
                        }) { Text(if (deleted) "Undo observation deletion" else "Delete observation") }
                    }
                }
                if (editing && position in pending) {
                    val isSkipped = position in skipped
                    TextButton(
                        enabled = !busy,
                        onClick = { skipped = ArrayList(if (isSkipped) skipped - position else skipped + position) },
                    ) { Text(if (isSkipped) "Undo skip" else "Mark skipped") }
                }
            }
        }
        data.sections.filter { it.componentPosition(components) == null }.forEach { section ->
            Text(section.label, style = MaterialTheme.typography.titleMedium)
            SectionDuration(listOf(section), execution, now)
        }
        val keys = components.mapNotNull { it.key }.toSet()
        data.measurements.filter { (it.payload as? JsonObject)?.field("componentKey") !in keys }.forEach { sample ->
            key(sample.id) { ReviewSample(sample, editing, busy) { samples[sample.id] = it } }
        }
        }
        if (editing && pending.any { it !in skipped }) {
            Text("Mark unfinished components as skipped before saving.",
                style = MaterialTheme.typography.bodySmall)
        }
        if (editing && shortStrength.any { it !in confirmedShortSets }) {
            Text("Acknowledge unperformed sets before saving. Only performed sets synchronize.",
                style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun SectionDuration(sections: List<TimerSection>, execution: WorkoutExecution, now: ExecutionTime) {
    if (sections.isEmpty()) return
    val total = sections.sumOf { it.elapsedAt(execution, now) }
    val estimated = sections.any { it.closedElapsedMs == null && (it.stoppedAtMs != null || it.workoutElapsedAtStartMs == null) }
    Text("${if (estimated) "Estimated duration" else "Duration"} · ${formatSeconds(total / 1000)}")
}

@Composable
internal fun ReviewSample(sample: PendingMeasurement, editing: Boolean, busy: Boolean, onDraft: (JsonObject?) -> Unit) {
    val payload = sample.payload as? JsonObject ?: return
    val seconds = payload.field("elapsedSeconds")?.toDoubleOrNull()?.toLong()
    val caption = listOfNotNull(
        payload.field("bout")?.let { "Interval $it" } ?: "Observation",
        payload.field("minute")?.let { "Minute $it" },
        seconds?.let { formatSeconds(it) },
    ).joinToString(" · ")
    val talkOptions = listOf("POS" to "Comfortable", "EQ" to "Borderline", "NEG" to "Difficult")
    Text(caption, style = MaterialTheme.typography.labelLarge)
    if (!editing || sample.type != "aerobic_sample") {
        val talk = talkOptions.firstOrNull { it.first == payload.field("talk") }?.second
        val details = listOfNotNull(
            payload.field("watts")?.let { "$it W" }, talk,
            payload.field("rpm")?.let { "$it rpm" }, payload.field("resistance")?.let { "Resistance $it" },
        ).joinToString(" · ")
        if (details.isNotBlank()) Text(details)
        return
    }
    val hasPower = payload.field("watts") != null
    val hasTalk = payload.field("talk") != null
    val bikeFields = payload.field("rpm") != null || payload.field("resistance") != null
    var watts by rememberSaveable { mutableStateOf(payload.field("watts").orEmpty()) }
    var rpm by rememberSaveable { mutableStateOf(payload.field("rpm").orEmpty()) }
    var resistance by rememberSaveable { mutableStateOf(payload.field("resistance").orEmpty()) }
    var talk by rememberSaveable { mutableStateOf(payload.field("talk").orEmpty()) }
    var talkChoices by rememberSaveable { mutableStateOf(false) }
    val power = watts.decimalOrNull()?.takeIf { it in 0.0..10_000.0 }
    val cadence = rpm.decimalOrNull()?.takeIf { it in 0.0..1000.0 }
    val level = resistance.decimalOrNull()?.takeIf { it in 0.0..10_000.0 }
    val valid = (watts.isBlank() || power != null) && (rpm.isBlank() || cadence != null) &&
        (resistance.isBlank() || level != null)
    val hasValue = power != null || cadence != null || level != null || talk.isNotBlank()
    val corrected = if (!valid || !hasValue) null else JsonObject(payload.toMutableMap().apply {
        listOf("watts" to power, "rpm" to cadence, "resistance" to level).forEach { (key, value) ->
            if (value == null) remove(key) else put(key, JsonPrimitive(value))
        }
        if (talk.isBlank()) remove("talk") else put("talk", JsonPrimitive(talk))
    })
    LaunchedEffect(corrected) { if (hasPower || hasTalk || bikeFields) onDraft(corrected) }
    if (hasPower) {
        OutlinedTextField(
            watts, { watts = it.take(12) }, modifier = Modifier.fillMaxWidth(),
            label = { Text("Power (W)") }, enabled = !busy, isError = watts.isNotBlank() && power == null,
            singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
        )
    }
    if (bikeFields) {
        OutlinedTextField(rpm, { rpm = it.take(12) }, label = { Text("Cadence (RPM)") },
            enabled = !busy, isError = rpm.isNotBlank() && cadence == null, singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
        OutlinedTextField(resistance, { resistance = it.take(12) }, label = { Text("Resistance") },
            enabled = !busy, isError = resistance.isNotBlank() && level == null, singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
    }
    if (hasTalk) {
        TextButton(onClick = { talkChoices = !talkChoices }, enabled = !busy) {
            val current = talkOptions.firstOrNull { it.first == talk }?.second
            Text(current?.let { "Talk test · $it" } ?: "Talk test")
        }
        if (talkChoices) {
            (talkOptions + ("" to "Clear talk test")).forEach { (code, label) ->
                TextButton(onClick = {
                    talk = code
                    talkChoices = false
                }, enabled = !busy, modifier = Modifier.padding(start = 12.dp)) { Text(label) }
            }
        }
    }
    if (!hasValue && (hasPower || hasTalk || bikeFields)) {
        Text("Keep at least one value or delete this observation.", color = MaterialTheme.colorScheme.error)
    }
}

private fun JsonObject.field(name: String) = (get(name) as? JsonPrimitive)?.contentOrNull

