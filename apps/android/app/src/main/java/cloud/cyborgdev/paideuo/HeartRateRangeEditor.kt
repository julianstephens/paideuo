package cloud.cyborgdev.paideuo

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

@Serializable
internal data class HeartRangeDraft(
    val componentKey: String = "",
    val start: String = "0:00",
    val end: String = "",
)
internal fun parseHeartDraft(draft: List<HeartRangeDraft>, state: HeartRangeState): List<HeartRange>? {
    val rows = draft.map { row ->
        val from = parseHeartOffset(row.start) ?: return null
        val until = parseHeartOffset(row.end) ?: return null
        HeartRange(row.componentKey, from, until)
    }.sortedBy { it.startOffsetMs }
    return rows.takeIf { validateHeartRanges(it, state.basis.stoppedAt - state.basis.startedAt,
        state.components.map { component -> component.key }.toSet()) }
}

/** Edits offsets only. No API operation changes the workout's authoritative timer sections. */
@Composable
internal fun HeartRateRangeEditor(
    state: HeartRangeState,
    busy: Boolean,
    error: String?,
    onSave: (List<HeartRange>) -> Unit,
    onReset: () -> Unit,
    onCancel: () -> Unit,
) {
    val initial = remember(state.basis, state.revision) {
        state.ranges.map { HeartRangeDraft(it.componentKey, formatHeartOffset(it.startOffsetMs),
            formatHeartOffset(it.endOffsetMs)) }
    }
    var draftJson by rememberSaveable(state.basis, state.revision) {
        mutableStateOf(apiJson.encodeToString(initial))
    }
    val draft = remember(draftJson) { apiJson.decodeFromString<List<HeartRangeDraft>>(draftJson) }
    fun change(rows: List<HeartRangeDraft>) { draftJson = apiJson.encodeToString(rows) }
    val ranges = parseHeartDraft(draft, state)
    PaideuoPanel {
        Text("Assign heart-rate windows", style = MaterialTheme.typography.titleLarge)
        Text("Times are minutes:seconds from recording start. Boundaries are stored separately from the workout timer.",
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text("Recording length: ${formatHeartOffset(state.basis.stoppedAt - state.basis.startedAt)}")
        draft.forEachIndexed { index, item ->
            PaideuoPanel {
                Text("Range ${index + 1}", style = MaterialTheme.typography.titleMedium)
                Text("Component", color = MaterialTheme.colorScheme.onSurfaceVariant)
                state.components.forEach { component ->
                    PaideuoChoice(component.name, item.componentKey == component.key, !busy, Modifier.fillMaxWidth()) {
                        change(draft.toMutableList().also { it[index] = item.copy(componentKey = component.key) })
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(item.start,
                        { value -> change(draft.toMutableList().also { it[index] = item.copy(start = value.take(14)) }) },
                        Modifier.weight(1f), label = { Text("Start") }, singleLine = true, enabled = !busy,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text))
                    OutlinedTextField(item.end,
                        { value -> change(draft.toMutableList().also { it[index] = item.copy(end = value.take(14)) }) },
                        Modifier.weight(1f), label = { Text("End") }, singleLine = true, enabled = !busy,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text))
                }
                WorkoutSecondaryButton("Remove range ${index + 1}", enabled = !busy) {
                    change(draft.filterIndexed { i, _ -> i != index })
                }
            }
        }
        if (ranges == null) {
            Text("Use valid, ordered, non-overlapping ranges within the recording.",
                color = MaterialTheme.colorScheme.error)
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        WorkoutSecondaryButton("Add range", enabled = !busy && draft.size < 1000) {
            change(draft + HeartRangeDraft(start = draft.lastOrNull()?.end ?: "0:00"))
        }
        WorkoutPrimaryButton("Save component ranges", enabled = !busy && ranges != null) {
            ranges?.let(onSave)
        }
        if (state.revision != null) {
            WorkoutSecondaryButton("Reset custom ranges", enabled = !busy, onClick = onReset)
        }
        WorkoutSecondaryButton("Cancel", enabled = !busy, onClick = onCancel)
    }
}
