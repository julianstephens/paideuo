package cloud.cyborgdev.paideuo

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.serialization.json.JsonObject

/**
 * Records are observed from Room, not inferred from the current cue screen. Missed slots are
 * derived from the existing persisted section timeline and can be completed after their cue.
 */
@Composable
internal fun WorkoutObservationHistory(
    execution: WorkoutExecution,
    componentKey: String,
    opportunities: List<MeasurementPrompt>,
    planner: PlannerViewModel,
    busy: Boolean,
    error: String?,
    onRecover: (MeasurementPrompt) -> Unit,
    onBack: () -> Unit,
) {
    val records by remember(execution.ownerId, execution.id) {
        planner.observedMeasurements(execution.ownerId, execution.id)
    }.collectAsStateWithLifecycle(initialValue = emptyList())
    val samples = records.filter {
        it.type == "aerobic_sample" &&
            (it.payload as? JsonObject)?.get("componentKey")?.let { value ->
                (value as? kotlinx.serialization.json.JsonPrimitive)?.content == componentKey
            } == true
    }.sortedBy { it.capturedAtMs }
    val recordedIds = samples.map { it.id }.toSet()
    val outstanding = opportunities.filter { it.eventId !in recordedIds }
    var editingId by rememberSaveable(execution.id, componentKey) { mutableStateOf<String?>(null) }
    var correction by remember(editingId) { mutableStateOf<JsonObject?>(null) }

    BackHandler(enabled = !busy) {
        if (editingId != null) editingId = null else onBack()
    }
    PaideuoScreen(header = { PaideuoHeader("Back to workout", onBack, enabled = !busy) }) {
        WorkoutScreenTitle(
            "Observation history",
            execution.prescription.title,
            "${samples.size} recorded · ${outstanding.size} outstanding",
        )
        if (samples.isNotEmpty()) PaideuoPanel {
            Text("Saved observations", style = MaterialTheme.typography.titleLarge)
            samples.forEach { sample ->
                key(sample.id) {
                val isEditing = editingId == sample.id
                ReviewSample(sample, editing = isEditing, busy = busy) { if (isEditing) correction = it }
                if (isEditing) {
                    WorkoutPrimaryButton(
                        "Save correction",
                        !busy && correction != null && correction != sample.payload,
                    ) {
                        correction?.let { corrected ->
                            planner.correctMeasurement(execution, sample.id, corrected) { editingId = null }
                        }
                    }
                    WorkoutSecondaryButton("Cancel correction", enabled = !busy) { editingId = null }
                } else {
                    WorkoutSecondaryButton("Edit observation", enabled = !busy) {
                        editingId = sample.id
                    }
                }
                }
            }
        }
        if (outstanding.isNotEmpty()) PaideuoPanel {
            Text("Missed measurement cues", style = MaterialTheme.typography.titleLarge)
            Text("Enter a late observation or leave it missing. Blank values are not recorded as zero.",
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            outstanding.forEach { opportunity ->
                val label = listOfNotNull(
                    opportunity.cue.bout?.let { "Bout $it" },
                    opportunity.cue.minute?.let { "minute $it" },
                    opportunity.cue.phase?.let { it.titleLabel() },
                    formatSeconds(opportunity.cue.seconds),
                ).joinToString(" · ")
                WorkoutSecondaryButton("Record $label", enabled = !busy) { onRecover(opportunity) }
            }
        }
        if (samples.isEmpty() && outstanding.isEmpty()) {
            PaideuoPanel { Text("No observations or elapsed measurement cues yet.") }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        WorkoutPrimaryButton("Done reviewing", enabled = !busy, onClick = onBack)
    }
}
