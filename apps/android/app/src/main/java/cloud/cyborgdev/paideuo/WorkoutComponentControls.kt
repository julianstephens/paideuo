package cloud.cyborgdev.paideuo

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent

@Composable
internal fun WorkoutPrimaryButton(label: String, enabled: Boolean, onClick: () -> Unit) {
    Button(onClick = onClick, enabled = enabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
        shape = MaterialTheme.shapes.medium,
    ) { Text(label) }
}

@Composable
internal fun StrengthControls(
    executionId: String,
    position: Int,
    component: PrescriptionComponent,
    result: ComponentProgress,
    enabled: Boolean,
    restMs: Long,
    onSet: (StrengthSet) -> Unit,
    onEndRest: () -> Unit,
    onComplete: () -> Unit,
) {
    val target = component.targets
    val targetRpe = target?.intensity?.let { it.value ?: it.min?.takeIf { min -> min == it.max } }
    val concreteReps = target?.reps?.takeIf { it.toIntOrNull() != null }
    val defaults = StrengthSet(target?.load?.value, target?.load?.unit, concreteReps, targetRpe)
    Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.padding(top = 8.dp)) {
        Text(
            "Set ${result.sets.size + 1}" + (component.setTarget?.let { " of $it" } ?: ""),
            style = MaterialTheme.typography.titleLarge,
        )
        val rest = target?.restSeconds?.takeIf { it > 0 }
        if (restMs > 0) {
            Text("Rest ${formatSeconds((restMs + 999) / 1000)}", style = MaterialTheme.typography.titleMedium)
            TextButton(onClick = onEndRest, enabled = enabled) { Text("End rest") }
        } else if (rest != null) {
            Text("Rest target ${formatSeconds(rest.toLong())}", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        key(executionId, position, result.sets.size) {
            StrengthSetEditor(defaults, enabled = enabled, showUnit = target?.load == null) { value ->
                WorkoutPrimaryButton(
                    if (component.setTarget == null) "Log set" else "Complete set",
                    enabled && restMs == 0L && value != null,
                ) { value?.let(onSet) }
            }
        }
        if (component.setTarget == null) {
            TextButton(onClick = onComplete, enabled = enabled) { Text("Complete exercise") }
        }
    }
}

@Composable
internal fun StrengthSetEditor(
    value: StrengthSet,
    enabled: Boolean,
    showUnit: Boolean = true,
    onDraft: ((StrengthSet?) -> Unit)? = null,
    controls: @Composable (StrengthSet?) -> Unit = {},
) {
    var load by rememberSaveable { mutableStateOf(value.load?.targetNumber().orEmpty()) }
    var unit by rememberSaveable { mutableStateOf(value.unit.orEmpty()) }
    var reps by rememberSaveable { mutableStateOf(value.reps.orEmpty()) }
    var rpe by rememberSaveable { mutableStateOf(value.rpe?.targetNumber().orEmpty()) }
    val parsedLoad = load.decimalOrNull()
    val parsedRpe = rpe.decimalOrNull()
    val loadError = load.isNotBlank() && (parsedLoad == null || !parsedLoad.isFinite() || parsedLoad < 0)
    val rpeError = rpe.isNotBlank() && (parsedRpe == null || parsedRpe !in 1.0..10.0)
    val unitError = load.isNotBlank() && unit.isBlank()
    val draft = StrengthSet(parsedLoad, unit.trim().takeIf { parsedLoad != null }, reps.trim().ifBlank { null }, parsedRpe)
        .takeIf { !loadError && !rpeError && !unitError && it.isValid() }
    LaunchedEffect(draft) { onDraft?.invoke(draft) }

    val loadField: @Composable (Modifier) -> Unit = { modifier ->
        MeasurementField("Load", load, { load = it.take(24) }, enabled, loadError, modifier,
            KeyboardType.Decimal, unit.takeUnless { showUnit || it.isBlank() })
    }
    val repsField: @Composable (Modifier) -> Unit = { modifier ->
        MeasurementField("Reps", reps, { reps = it.take(200) }, enabled, false, modifier, KeyboardType.Text)
    }
    val rpeField: @Composable (Modifier) -> Unit = { modifier ->
        MeasurementField("RPE", rpe, { rpe = it.take(12) }, enabled, rpeError, modifier, KeyboardType.Decimal, "/ 10")
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            if (maxWidth >= 270.dp && LocalDensity.current.fontScale <= 1.25f) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    loadField(Modifier.weight(1f))
                    repsField(Modifier.weight(1f))
                    rpeField(Modifier.weight(1f))
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    loadField(Modifier.fillMaxWidth())
                    repsField(Modifier.fillMaxWidth())
                    rpeField(Modifier.fillMaxWidth())
                }
            }
        }
        if (showUnit && (load.isNotBlank() || unit.isNotBlank())) {
            MeasurementField("Load unit", unit, { unit = it.take(32) }, enabled, unitError, Modifier.fillMaxWidth(),
                KeyboardType.Text)
        }
        controls(draft)
    }
}

@Composable
private fun MeasurementField(
    label: String, value: String, onChange: (String) -> Unit, enabled: Boolean, error: Boolean,
    modifier: Modifier, keyboard: KeyboardType, suffix: String? = null,
) {
    OutlinedTextField(value, onChange, modifier, label = { Text(label) },
        suffix = suffix?.let { { Text(it) } }, enabled = enabled, isError = error,
        singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = keyboard))
}

private fun String.decimalOrNull() = trim().replace(',', '.').toDoubleOrNull()

@Composable
internal fun TimedControls(
    component: PrescriptionComponent,
    phases: List<WorkoutPhase>,
    elapsedMs: Long?,
    enabled: Boolean,
    onStart: () -> Unit,
    onComplete: () -> Unit,
) {
    val phaseIndex = phases.indexOfFirst { elapsedMs != null && elapsedMs / 1000 in it.start until it.end }
    val phase = phases.getOrNull(phaseIndex)
    val next = if (elapsedMs == null) phases.firstOrNull() else phase?.let { phases.getOrNull(phaseIndex + 1) }
    val duration = phase?.let { (it.end - it.start) * 1000 }
        ?: phases.firstOrNull()?.let { (it.end - it.start) * 1000 } ?: component.durationTargetMs
    val remaining = when {
        phase != null && elapsedMs != null -> phase.end * 1000 - elapsedMs
        phases.isNotEmpty() && elapsedMs != null -> 0
        duration != null -> (duration - (elapsedMs ?: 0)).coerceAtLeast(0)
        else -> null
    }
    Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = MaterialTheme.shapes.medium) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val label = phase?.label() ?: when {
                elapsedMs != null && remaining == 0L -> "Target reached"
                elapsedMs == null && next != null -> "Ready for ${next.label().lowercase()}"
                component.isMobility -> "Mobility"
                else -> "Aerobic effort"
            }
            Text(label, style = MaterialTheme.typography.titleMedium)
            Text(formatSeconds(if (remaining == null) (elapsedMs ?: 0) / 1000 else (remaining + 999) / 1000),
                style = MaterialTheme.typography.displaySmall)
            if (elapsedMs != null && duration != null && duration > 0 && remaining != null) {
                LinearProgressIndicator(progress = { 1f - (remaining.toFloat() / duration).coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth())
            }
            if (next != null && elapsedMs != null) Text("Next · ${next.label()} · ${formatSeconds(next.end - next.start)}")
        }
    }
    if (elapsedMs == null) {
        WorkoutPrimaryButton("Start", enabled, onStart)
    } else {
        WorkoutPrimaryButton("Complete component", enabled, onComplete)
    }
}

private fun WorkoutPhase.label() = when (type.value) {
    "work" -> "${modality?.titleLabel() ?: "Work"} · Interval $bout"
    "recovery" -> modality?.let { "${it.titleLabel()} · Recovery" } ?: "Recovery"
    "warmup" -> "Warm-up"
    else -> "Cool-down"
}
