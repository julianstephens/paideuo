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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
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
    val busy = action?.busy == true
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
    Column(
        Modifier.fillMaxSize().imePadding().verticalScroll(scroll),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        LargeIconButton(R.drawable.ic_arrow_back, if (editing) "Back to workout" else "Back to overview",
            enabled = !busy, onClick = close)
        Text(if (editing) "Review workout" else "Workout results", style = MaterialTheme.typography.headlineMedium)
        PaideuoPanel(highlighted = true) {
            val prescription = execution.prescription
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                WorkoutTile(prescription.sessionType.value, active = true)
                Text(prescription.title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
            }
            Text("Active time · ${formatSeconds(execution.elapsedMs / 1000)}", color = PaideuoMint)
            if (prescription.exceedsPlannedDuration(execution.elapsedMs)) {
                Text("Active time exceeds the planned duration.", style = MaterialTheme.typography.bodySmall)
            }
            if (!editing) {
                Text(if (execution.state == ExecutionState.synced) "Synced" else "Saved on this device · Not synced",
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        action?.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        val loaded = data
        when {
            loaded != null -> key(execution.id, editing) {
                ReviewResults(execution, progress, loaded, editing, busy) { planner.saveReview(execution, it) }
            }
            failed -> {
                Text("Could not load recorded work.", color = MaterialTheme.colorScheme.error)
                TextButton(onClick = { attempt++ }) { Text("Retry") }
            }
            else -> CircularProgressIndicator()
        }
    }
}

@Composable
private fun ReviewResults(
    execution: WorkoutExecution,
    progress: WorkoutProgress,
    data: WorkoutReviewData,
    editing: Boolean,
    busy: Boolean,
    onSave: (WorkoutReviewEdits) -> Unit,
) {
    val components = remember(execution.prescriptionJson) { execution.prescription.components }
    val pending = components.indices.filter { progress.component(it).status == ComponentStatus.Pending }
    var skipped by rememberSaveable { mutableStateOf(arrayListOf<Int>()) }
    var notes by rememberSaveable { mutableStateOf(progress.notes) }
    val sets = remember { mutableStateMapOf<Pair<Int, Int>, StrengthSet?>() }
    val samples = remember { mutableStateMapOf<String, JsonObject?>() }
    val now = data.now
    if (editing && pending.any { it !in skipped }) {
        TextButton(onClick = { skipped = ArrayList(pending) }, enabled = !busy) { Text("Skip all unfinished") }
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
            SectionDuration(sections, execution, now)
            result.sets.forEachIndexed { ordinal, original ->
                Text("Set ${ordinal + 1}", style = MaterialTheme.typography.labelLarge)
                if (editing) {
                    key(position, ordinal) {
                        StrengthSetEditor(original, enabled = !busy, onDraft = { sets[position to ordinal] = it })
                    }
                } else {
                    val recorded = listOfNotNull(
                        original.load?.let { "${it.targetNumber()} ${original.unit.orEmpty()}".trim() },
                        original.reps?.let { "$it reps" },
                        original.rpe?.let { "RPE ${it.targetNumber()}" },
                    ).joinToString(" · ")
                    Text(recorded.ifBlank { "Set logged" })
                }
            }
            measurements.forEach { sample ->
                key(sample.id) { ReviewSample(sample, editing, busy) { samples[sample.id] = it } }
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
    if (editing) {
        OutlinedTextField(
            value = notes, onValueChange = { notes = it.take(10_000) }, modifier = Modifier.fillMaxWidth(),
            label = { Text("Workout notes") }, enabled = !busy, minLines = 2,
        )
        val valid = sets.values.none { it == null } && samples.values.none { it == null }
        WorkoutPrimaryButton("Save workout", !busy && valid && pending.all { it in skipped }) {
            val results = components.indices.associateWith { position ->
                val original = progress.component(position)
                original.copy(
                    sets = original.sets.mapIndexed { ordinal, set -> sets[position to ordinal] ?: set },
                    status = if (position in skipped) ComponentStatus.Skipped else original.status,
                )
            }
            val corrections = samples.mapNotNull { (id, value) ->
                value?.takeIf { updated -> data.measurements.any { it.id == id && it.payload != updated } }
                    ?.let { id to it }
            }.toMap()
            onSave(WorkoutReviewEdits(results, notes, corrections))
        }
        if (pending.any { it !in skipped }) {
            Text("Mark unfinished components as skipped before saving.", style = MaterialTheme.typography.bodySmall)
        }
    } else if (notes.isNotBlank()) {
        Text("Workout notes", style = MaterialTheme.typography.titleMedium)
        Text(notes)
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
private fun ReviewSample(sample: PendingMeasurement, editing: Boolean, busy: Boolean, onDraft: (JsonObject?) -> Unit) {
    val payload = sample.payload as? JsonObject ?: return
    val seconds = payload.field("elapsedSeconds")?.toDoubleOrNull()?.toLong()
    val caption = if (seconds == null) "Aerobic measurement" else "Measurement · ${formatSeconds(seconds)}"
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
    var watts by rememberSaveable { mutableStateOf(payload.field("watts").orEmpty()) }
    var talk by rememberSaveable { mutableStateOf(payload.field("talk").orEmpty()) }
    var talkChoices by rememberSaveable { mutableStateOf(false) }
    val powerValid = watts.isBlank() || watts.toIntOrNull()?.let { it in 0..10_000 } == true
    val hasValue = watts.isNotBlank() || talk.isNotBlank() ||
        payload.field("rpm") != null || payload.field("resistance") != null
    val corrected = remember(payload, watts, talk, powerValid, hasValue) {
        if (!powerValid || !hasValue) null else JsonObject(payload.toMutableMap().apply {
            if (watts != payload.field("watts").orEmpty()) {
                if (watts.isBlank()) remove("watts") else put("watts", JsonPrimitive(watts.toInt()))
            }
            if (talk != payload.field("talk").orEmpty()) {
                if (talk.isBlank()) remove("talk") else put("talk", JsonPrimitive(talk))
            }
        })
    }
    LaunchedEffect(corrected) { if (hasPower || hasTalk) onDraft(corrected) }
    if (hasPower) {
        OutlinedTextField(
            watts, { watts = it.take(6) }, modifier = Modifier.fillMaxWidth(),
            label = { Text("Power (W)") }, enabled = !busy, isError = !powerValid, singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
        )
    }
    if (hasTalk) {
        TextButton(onClick = { talkChoices = !talkChoices }, enabled = !busy) {
            val current = talkOptions.firstOrNull { it.first == talk }?.second
            Text(current?.let { "Talk test · $it" } ?: "Talk test")
        }
        if (talkChoices) {
            val choices = talkOptions + listOfNotNull(("" to "Clear talk test").takeIf { hasPower })
            choices.forEach { (code, label) ->
                TextButton(onClick = {
                    talk = code
                    talkChoices = false
                }, enabled = !busy, modifier = Modifier.padding(start = 12.dp)) { Text(label) }
            }
        }
    }
    if (!hasValue && (hasPower || hasTalk)) {
        Text("Keep at least one value for this measurement.", color = MaterialTheme.colorScheme.error)
    }
}

private fun JsonObject.field(name: String) = (get(name) as? JsonPrimitive)?.contentOrNull
