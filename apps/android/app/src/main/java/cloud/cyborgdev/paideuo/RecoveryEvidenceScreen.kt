package cloud.cyborgdev.paideuo

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

@Composable
internal fun RecoveryEvidenceSection(
    day: RecoveryDayState,
    loading: Boolean,
    offline: Boolean,
    action: ExecutionActionState,
    now: () -> ExecutionTime,
    onEdit: (String, (RecoveryDraft) -> RecoveryDraft) -> Unit,
    onSave: (String) -> Unit,
    onDiscard: (String) -> Unit,
    onRefresh: () -> Unit,
) {
    if (loading) Text("Loading recovery evidence…", style = MaterialTheme.typography.bodySmall)
    if (action.error != null) Text(action.error, color = MaterialTheme.colorScheme.error)
    for (assignment in day.assignments) {
        if (day.entries.none { it.snapshot.occurrenceKey == assignment.occurrenceKey }) {
            DayMenuPanel(padding = 12, spacing = 6) {
                Text(assignment.title ?: "Recovery prescription", style = MaterialTheme.typography.titleMedium)
                Text("Prescription and log unavailable on this device. Connect and refresh to download them.")
            }
        }
    }
    for (entry in day.entries) {
        key(entry.snapshot.occurrenceKey, entry.snapshot.snapshotHash) {
            RecoveryEvidencePanel(entry, day.isCurrent(entry), loading || action.busy, offline, now,
                { onEdit(entry.snapshot.occurrenceKey, it) }, { onSave(entry.snapshot.occurrenceKey) },
                { onDiscard(entry.snapshot.occurrenceKey) })
        }
    }
    if (day.entries.isNotEmpty() || day.assignments.isNotEmpty()) {
        WorkoutSecondaryButton("Refresh recovery", !offline && !loading && !action.busy, onClick = onRefresh)
    }
}

@Composable
private fun RecoveryEvidencePanel(
    entry: RecoveryEvidence,
    current: Boolean,
    busy: Boolean,
    offline: Boolean,
    now: () -> ExecutionTime,
    onEdit: ((RecoveryDraft) -> RecoveryDraft) -> Unit,
    onSave: () -> Unit,
    onDiscard: () -> Unit,
) {
    val draft = entry.editDraft()
    val canEdit = !busy && entry.pending == null && !entry.draftConflict &&
        (current || entry.latest?.snapshot == entry.snapshot)
    val canSave = canEdit && draft.timer == null && draft.notes.length <= 10000 &&
        draft.activities.all { it.valid() } && draft.capturedSeconds.keys.all { id ->
            draft.activities.any { it.componentKey == id && it.performed }
        }
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    var notesOpen by rememberSaveable { mutableStateOf(false) }
    var discardOpen by rememberSaveable { mutableStateOf(false) }
    DayMenuPanel(padding = 12, spacing = 8) {
        Text(entry.snapshot.title, style = MaterialTheme.typography.titleMedium)
        Text(entry.snapshot.purpose, style = MaterialTheme.typography.bodySmall)
        Text((if (current) "Scheduled recovery · " else "Pinned recovery · ") + entry.snapshot.date,
            style = MaterialTheme.typography.labelMedium, color = PaideuoPale)
        Text(when {
            entry.rejected -> "Server rejected this saved log. Review the conflict before replacing it."
            entry.pending != null -> "Saved on this device · Pending sync"
            entry.draftConflict -> "Server evidence changed. Your local draft is preserved."
            entry.draft != null -> "Local draft · Not submitted"
            entry.latest != null -> "Confirmed · Revision " + entry.latest.version
            else -> "Not logged"
        }, style = MaterialTheme.typography.bodySmall)
        if (!current && entry.latest?.snapshot != entry.snapshot)
            Text("This prescription is no longer assigned. A first log cannot be submitted against it.", color = MaterialTheme.colorScheme.error)
        for (activity in entry.snapshot.activities) {
            val outcome = draft.activities.single { it.componentKey == activity.componentKey }
            val seconds = draft.capturedSeconds[activity.componentKey] ?: outcome.actualDurationSeconds
            HorizontalDivider()
            Text(listOfNotNull(activity.title, activity.durationMinutes?.let { "$it min planned" }).joinToString(" · "),
                style = MaterialTheme.typography.titleSmall)
            activity.instructions?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
            Text(recoveryStatusLabel(outcome.status) + (seconds?.let { " · " + durationLabel(it) + " actual" } ?: ""),
                color = PaideuoPale)
            outcome.reason?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
            if (canEdit) {
                WorkoutSecondaryButton("Record outcome", draft.timer == null) { editing = activity.componentKey }
            }
            val timer = draft.timer
            if (timer?.componentKey == activity.componentKey) {
                var elapsed by remember(timer) { mutableStateOf(timer.seconds(now())) }
                LaunchedEffect(timer) {
                    while (true) { elapsed = timer.seconds(now()); delay(1000) }
                }
                Text(elapsed?.let { durationLabel(it) } ?: "Timer interrupted · enter actual duration manually",
                    style = MaterialTheme.typography.titleLarge)
                WorkoutSecondaryButton(if (elapsed == null) "Clear interrupted timer" else "Stop timer", canEdit) {
                    val time = now()
                    onEdit { old ->
                        val running = checkNotNull(old.timer)
                        val captured = running.seconds(time)
                        old.copy(timer = null, capturedSeconds = if (captured != null)
                            old.capturedSeconds + (running.componentKey to captured) else old.capturedSeconds)
                    }
                }
            } else if (canEdit && draft.timer == null) {
                WorkoutSecondaryButton("Start timer", now().boot != null) {
                    val time = now()
                    onEdit { old ->
                        check(old.timer == null)
                        old.copy(timer = RecoveryTimer(activity.componentKey, time.monotonicMs, checkNotNull(time.boot)))
                    }
                }
            }
        }
        if (entry.snapshot.assessments.isNotEmpty())
            Text("Assess: " + entry.snapshot.assessments.joinToString("; "), style = MaterialTheme.typography.bodySmall)
        if (draft.notes.isNotBlank()) Text(draft.notes, style = MaterialTheme.typography.bodySmall)
        if (canEdit) {
            WorkoutSecondaryButton(if (draft.notes.isBlank()) "Add private notes" else "Edit private notes", draft.timer == null) { notesOpen = true }
            if (!canSave && draft.capturedSeconds.isNotEmpty() && draft.timer == null)
                Text("Record a performed outcome or clear the captured duration before saving.")
            WorkoutPrimaryButton(if (entry.latest == null) "Save recovery log" else "Save correction", canSave, onClick = onSave)
        }
        if (entry.pending != null && !entry.rejected)
            WorkoutPrimaryButton("Retry sync", !busy && !offline, onClick = onSave)
        if (entry.draftConflict || entry.rejected) {
            entry.latest?.let { receipt ->
                HorizontalDivider()
                Text("Server revision " + receipt.version + " · " + receipt.date, style = MaterialTheme.typography.titleSmall)
                receipt.snapshot.activities.zip(receipt.activities).forEach { (activity, outcome) ->
                    Text(activity.title + " · " + recoveryStatusLabel(outcome.status) +
                        (outcome.actualDurationSeconds?.let { " · " + durationLabel(it) + " actual" } ?: ""))
                    outcome.reason?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                }
                if (receipt.notes.isNotBlank()) Text(receipt.notes, style = MaterialTheme.typography.bodySmall)
            }
            Text("The saved local values above have not been applied to the server revision.")
        }
        if (entry.rejected || (entry.pending == null && entry.draft != null)) {
            WorkoutSecondaryButton(if (entry.rejected || entry.draftConflict) "Discard local change" else "Discard draft", !busy) { discardOpen = true }
        }
    }
    val selected = editing
    if (selected != null && canEdit) {
        val outcome = draft.activities.single { it.componentKey == selected }
        RecoveryOutcomeDialog(
            outcome, draft.capturedSeconds[selected] ?: outcome.actualDurationSeconds,
            onDismiss = { editing = null },
            onApply = { status, reason, seconds ->
                val resolvedAt = if (status == "unresolved") null
                    else if (status == outcome.status) outcome.resolvedAt else now().wallMs
                onEdit { old ->
                    old.copy(activities = old.activities.map {
                        if (it.componentKey == selected) RecoveryOutcome(selected, status, resolvedAt, reason, seconds) else it
                    }, capturedSeconds = old.capturedSeconds - selected)
                }
                editing = null
            },
        )
    }
    if (notesOpen && canEdit) {
        var notes by rememberSaveable { mutableStateOf(draft.notes) }
        AlertDialog(onDismissRequest = { notesOpen = false }, title = { Text("Private recovery notes") },
            text = { OutlinedTextField(notes, { notes = it }, label = { Text("Notes") }) },
            confirmButton = { TextButton(enabled = notes.length <= 10000, onClick = {
                onEdit { it.copy(notes = notes) }; notesOpen = false
            }) { Text("Apply") } },
            dismissButton = { TextButton(onClick = { notesOpen = false }) { Text("Cancel") } })
    }
    if (discardOpen) {
        AlertDialog(onDismissRequest = { discardOpen = false }, title = { Text("Discard local recovery change?") },
            text = { Text("This removes the unsent or rejected local changes. Confirmed server evidence is not deleted.") },
            confirmButton = { TextButton(onClick = { discardOpen = false; onDiscard() }) { Text("Discard") } },
            dismissButton = { TextButton(onClick = { discardOpen = false }) { Text("Cancel") } })
    }
}

private fun durationLabel(seconds: Int) = "%d:%02d".format(java.util.Locale.ROOT, seconds / 60, seconds % 60)

@Composable
private fun RecoveryOutcomeDialog(
    outcome: RecoveryOutcome,
    captured: Int?,
    onDismiss: () -> Unit,
    onApply: (String, String?, Int?) -> Unit,
) {
    var status by rememberSaveable { mutableStateOf(outcome.status) }
    var reason by rememberSaveable { mutableStateOf(outcome.reason.orEmpty()) }
    var duration by rememberSaveable { mutableStateOf(captured?.toString().orEmpty()) }
    val performed = status in listOf("completed_as_prescribed", "modified")
    val reasonAllowed = status in listOf("modified", "skipped")
    val seconds = duration.toIntOrNull()
    AlertDialog(onDismissRequest = onDismiss, title = { Text("Activity outcome") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                recoveryStatuses.forEach { value ->
                    Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                        RadioButton(selected = status == value, onClick = { status = value })
                        Text(recoveryStatusLabel(value))
                    }
                }
                if (performed) OutlinedTextField(duration, { duration = it }, label = { Text("Actual seconds (optional)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    isError = duration.isNotBlank() && (seconds == null || seconds !in 0..86400))
                if (reasonAllowed) OutlinedTextField(reason, { reason = it }, label = { Text("Reason (optional)") })
                if (!performed && captured != null) Text("Applying this outcome clears the captured duration.")
            }
        },
        confirmButton = {
            TextButton(enabled = (!performed || duration.isBlank() || (seconds != null && seconds in 0..86400)) &&
                (!reasonAllowed || reason.length <= 10000), onClick = {
                onApply(status, reason.trim().takeIf { reasonAllowed && it.isNotEmpty() }, seconds.takeIf { performed })
            }) { Text("Apply") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
