package cloud.cyborgdev.paideuo

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent

@Composable
internal fun WorkoutPrimaryButton(label: String, enabled: Boolean, icon: PaideuoIcon? = null, onClick: () -> Unit) {
    Button(onClick = onClick, enabled = enabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
        shape = MaterialTheme.shapes.medium,
    ) {
        if (icon != null) PaideuoGlyph(icon, Modifier.padding(end = 6.dp))
        Text(label, style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
internal fun WorkoutSecondaryButton(
    label: String,
    enabled: Boolean = true,
    modifier: Modifier = Modifier.fillMaxWidth(),
    icon: PaideuoIcon? = null,
    onClick: () -> Unit,
) {
    FilledTonalButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.heightIn(min = 48.dp),
        shape = MaterialTheme.shapes.medium,
    ) {
        if (icon != null) PaideuoGlyph(icon, Modifier.padding(end = 6.dp))
        Text(label, style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
internal fun WorkoutScreenTitle(title: String, context: String, subtitle: String? = null) {
    PaideuoTitle(
        title, context, subtitle,
        modifier = Modifier.padding(top = 4.dp, bottom = 4.dp),
        titleStyle = MaterialTheme.typography.headlineLarge.copy(fontSize = 34.sp, lineHeight = 39.sp),
    )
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
    var setNotes by rememberSaveable { mutableStateOf(value.notes) }
    val parsedLoad = load.decimalOrNull()
    val parsedRpe = rpe.decimalOrNull()
    val loadError = load.isNotBlank() && (parsedLoad == null || !parsedLoad.isFinite() || parsedLoad < 0)
    val rpeError = rpe.isNotBlank() && (parsedRpe == null || parsedRpe !in 1.0..10.0)
    val unitError = load.isNotBlank() && unit !in setOf("lb", "kg")
    val draft = StrengthSet(parsedLoad, unit.trim().takeIf { parsedLoad != null }, reps.trim().ifBlank { null }, parsedRpe, setNotes.trim())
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
            Text("Load unit", style = MaterialTheme.typography.labelLarge)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("lb", "kg").forEach { option ->
                    PaideuoChoice(option, unit == option, enabled, Modifier.weight(1f)) { unit = option }
                }
            }
            if (unitError) Text("Choose lb or kg.", color = MaterialTheme.colorScheme.error)
        }
        OutlinedTextField(setNotes, { setNotes = it.take(10_000) }, Modifier.fillMaxWidth(),
            label = { Text("Set note · optional") }, enabled = enabled, minLines = 1, maxLines = 3)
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

@Composable
internal fun TimedControls(
    component: PrescriptionComponent,
    phases: List<WorkoutPhase>,
    elapsedMs: Long?,
    controls: @Composable () -> Unit,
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
    val label = phase?.label() ?: when {
        elapsedMs != null && remaining == 0L -> "Target reached"
        elapsedMs == null && next != null -> "Ready for ${next.label().lowercase()}"
        component.isMobility -> "Mobility timer"
        component.isAerobic -> "Aerobic timer"
        else -> "Activity timer"
    }
    PaideuoPanel(bordered = false) {
        val secondsLeft = remaining?.let { (it + 999) / 1000 }
        if (phase != null && secondsLeft != null && duration != null) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.primaryContainer) {
                    Text(phase.label(), Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                        style = MaterialTheme.typography.labelLarge, color = PaideuoMint)
                }
                Text("${formatSeconds(secondsLeft)} remaining", style = MaterialTheme.typography.titleMedium)
            }
        } else {
            PaideuoStatus(label, PaideuoIcon.Clock)
        }
        val mainSeconds = if (phase != null) secondsLeft ?: 0
            else if (elapsedMs == null) duration?.div(1000) ?: 0
            else if (phases.isNotEmpty()) 0
            else secondsLeft ?: elapsedMs / 1000
        Text(
            formatSeconds(mainSeconds),
            style = MaterialTheme.typography.displayMedium.copy(
                fontSize = 48.sp, lineHeight = 54.sp, fontFeatureSettings = "tnum",
            ),
        )
        if (component.instructions.isNotBlank()) {
            Text(component.instructions, color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyLarge)
        }
        if (phase != null) {
            Text("${phase.label()} · ${formatSeconds(phase.end - phase.start)} target",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium)
        }
        if (duration != null && duration > 0 && remaining != null) {
            PaideuoProgress({ 1f - (remaining.toFloat() / duration).coerceIn(0f, 1f) })
        }
        controls()
    }
    if (next != null && elapsedMs != null) PaideuoPanel(bordered = false) {
        PaideuoStatus("Next")
        Text("${next.label()} · ${formatSeconds(next.end - next.start)}", style = MaterialTheme.typography.titleLarge)
    }
}

private fun WorkoutPhase.label() = when (type.value) {
    "work" -> "${modality?.titleLabel() ?: "Work"} · Interval $bout"
    "recovery" -> modality?.let { "${it.titleLabel()} · Recovery" } ?: "Recovery"
    "warmup" -> "Warm-up"
    else -> "Cool-down"
}

@Composable
internal fun ComponentActualEditor(
    value: ComponentProgress,
    enabled: Boolean,
    timed: Boolean,
    aerobic: Boolean,
    estimatedMinutes: Long? = null,
    controls: @Composable (ComponentProgress?) -> Unit,
) {
    var minutes by rememberSaveable { mutableStateOf(value.durationMin?.toString().orEmpty()) }
    var rounds by rememberSaveable { mutableStateOf(value.rounds?.toString().orEmpty()) }
    var notes by rememberSaveable { mutableStateOf(value.notes) }
    var rpe by rememberSaveable { mutableStateOf(value.rpe?.targetNumber().orEmpty()) }
    val actual = value.copy(durationMin = minutes.toLongOrNull(), rounds = rounds.toLongOrNull(),
        notes = notes, rpe = rpe.decimalOrNull())
    val validMinutes = minutes.isBlank() || actual.durationMin?.let { it in 0..MAX_WHOLE_ACTUAL } == true
    val validRounds = rounds.isBlank() || actual.rounds?.let { it in 0..MAX_WHOLE_ACTUAL } == true
    val validRpe = rpe.isBlank() || actual.rpe?.let { it in 1.0..10.0 } == true
    if (timed) {
        val label = estimatedMinutes?.let { "Duration (minutes) · Timer: $it" } ?: "Duration (minutes)"
        MeasurementField(label, minutes, { minutes = it.take(16) }, enabled,
            !validMinutes, Modifier.fillMaxWidth(), KeyboardType.Number)
        MeasurementField("Rounds", rounds, { rounds = it.take(16) }, enabled,
            !validRounds, Modifier.fillMaxWidth(), KeyboardType.Number)
    }
    if (aerobic) {
        MeasurementField("Component RPE", rpe, { rpe = it.take(12) }, enabled,
            !validRpe, Modifier.fillMaxWidth(), KeyboardType.Decimal)
    }
    OutlinedTextField(notes, { notes = it.take(10_000) }, label = { Text("Component notes") },
        enabled = enabled, modifier = Modifier.fillMaxWidth())
    controls(actual.takeIf { validMinutes && validRounds && validRpe && it.validActuals() })
}
