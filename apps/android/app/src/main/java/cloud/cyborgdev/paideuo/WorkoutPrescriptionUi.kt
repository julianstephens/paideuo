package cloud.cyborgdev.paideuo

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot
import java.util.Locale

internal fun String.titleLabel() = replace('_', ' ').replaceFirstChar { it.titlecase(Locale.getDefault()) }

internal fun workoutDuration(min: Long?, max: Long?) = when {
    min != null && max != null && min != max -> "$min–$max min"
    min != null -> "$min min"
    max != null -> "Up to $max min"
    else -> null
}

internal fun Double.targetNumber(): String = if (this == toLong().toDouble()) toLong().toString() else toString()

internal fun PrescriptionComponent.summary(): String {
    val target = targets
    val setRep = listOfNotNull(target?.sets?.let { "$it sets" }, target?.reps?.let { "$it reps" })
        .joinToString(" × ").ifBlank { null }
    val intensity = target?.intensity?.let {
        it.value?.targetNumber() ?: listOfNotNull(it.min, it.max).distinct().joinToString("–") { n -> n.targetNumber() }
    }?.takeIf { it.isNotBlank() }?.let { "RPE $it" }
    val timed = target?.workSeconds?.takeIf { it > 0 }?.let { work ->
        val rest = target.restSeconds?.takeIf { it > 0 }
        listOfNotNull(
            target.repetitions?.let { "$it × ${work.targetNumber()} s" } ?: "${work.targetNumber()} s work",
            rest?.let { "${it.targetNumber()} s recovery" },
        ).joinToString(" / ")
    }
    return listOfNotNull(
        setRep, target?.load?.let { "${it.value.targetNumber()} ${it.unit}" }, intensity,
        workoutDuration(durationMin, durationMax), timed,
        target?.restSeconds?.takeIf { it > 0 && timed == null }?.let { "${it.targetNumber()} s rest" },
        target?.grade?.let { listOfNotNull(it.min, it.max).distinct().joinToString("–").ifBlank { null } },
        target?.angleDegrees?.let { "${it.targetNumber()}°" },
    ).joinToString(" · ")
}

@Composable
internal fun PrescriptionOverview(
    prescription: PrescriptionSnapshot,
    progress: WorkoutProgress? = null,
    selected: Int? = null,
    onSelect: ((Int) -> Unit)? = null,
    status: String? = null,
    inProgress: Set<Int> = emptySet(),
) {
    Text(prescription.title, style = MaterialTheme.typography.headlineMedium)
    val summary = listOfNotNull(
        prescription.sessionType.value.titleLabel(),
        workoutDuration(prescription.plannedDurationMin, prescription.plannedDurationMax), status,
    ).joinToString(" · ")
    Text(summary, color = MaterialTheme.colorScheme.onSurfaceVariant)
    if (prescription.description.isNotBlank()) Text(prescription.description)
    if (prescription.notes.isNotBlank()) Text(prescription.notes)
    prescription.components.forEachIndexed { index, component ->
        val modifier = if (onSelect == null) Modifier else Modifier.clickable { onSelect(index) }
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.medium,
            color = if (index == selected) MaterialTheme.colorScheme.primaryContainer
            else MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column(modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (index == selected) {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary))
                    }
                    Text(component.name, style = MaterialTheme.typography.titleMedium)
                }
                val result = progress?.component(index)
                val setCount = result?.sets?.size ?: 0
                val started = setCount > 0 || result?.draft != null || index in inProgress
                val componentStatus = when {
                    result?.status == ComponentStatus.Complete -> "Completed"
                    result?.status == ComponentStatus.Skipped -> "Skipped"
                    progress == null -> null
                    started -> "In progress"
                    else -> "Not started"
                }
                val setLabel = setCount.takeIf { it > 0 && result?.status != ComponentStatus.Skipped }
                    ?.let { if (it == 1) "1 set logged" else "$it sets logged" }
                val details = listOfNotNull(
                    component.classification?.value?.titleLabel(), "Optional".takeIf { component.optional == true },
                    componentStatus, setLabel, component.routine?.let { "${it.name} · Round ${it.round}" },
                ).joinToString(" · ")
                if (details.isNotBlank()) Text(details, style = MaterialTheme.typography.bodySmall)
                val targets = component.summary()
                if (targets.isNotBlank()) Text(targets)
                val intervals = component.targets?.segments.orEmpty().joinToString(" · ") {
                    "${it.modality?.value?.titleLabel() ?: it.type.value.titleLabel()} ${formatSeconds(it.durationSeconds)}"
                }
                if (intervals.isNotBlank()) Text(intervals, style = MaterialTheme.typography.bodyMedium)
                if (component.instructions.isNotBlank()) Text(component.instructions)
            }
        }
    }
}
