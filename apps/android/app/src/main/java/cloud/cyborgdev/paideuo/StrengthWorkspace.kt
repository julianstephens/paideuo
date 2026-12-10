package cloud.cyborgdev.paideuo

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.size
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent

private enum class SetField { Load, Reps, Rpe }

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun StrengthWorkspace(
    component: PrescriptionComponent,
    result: ComponentProgress,
    draft: StrengthSetDraft,
    active: Boolean,
    busy: Boolean,
    restMs: Long,
    error: String?,
    workoutTitle: String,
    recordedWorkoutSets: Int,
    prescribedWorkoutSets: Long,
    previousLoad: LastStrengthLoad?,
    exerciseId: String?,
    showLoadHistory: Boolean,
    recentLoads: List<LastStrengthLoad>,
    recentLoadsLoading: Boolean,
    recentLoadsError: Boolean,
    onToggleLoadHistory: () -> Unit,
    previousLoadLoading: Boolean,
    previousLoadError: Boolean,
    onRetryPreviousLoad: () -> Unit,
    onDraft: (StrengthSetDraft) -> Unit,
    onSelect: (Int) -> Unit,
    onDelete: (String, () -> Unit) -> Unit,
    onEdit: (Int, StrengthSet, () -> Unit) -> Unit,
    onCompleteExercise: () -> Unit,
) {
    val pending = result.status == ComponentStatus.Pending
    val ordinal = draft.ordinal
    val target = component.setTarget
    var field by rememberSaveable(ordinal) { mutableStateOf<SetField?>(null) }
    var editing by rememberSaveable { mutableStateOf<Int?>(null) }
    var noteExpanded by rememberSaveable(ordinal) { mutableStateOf(draft.notes.isNotBlank()) }
    var confirmPartial by rememberSaveable(component.key) { mutableStateOf(false) }
    var showOptionalLoad by rememberSaveable(component.key) {
        mutableStateOf(component.targets?.load != null || draft.load.isNotBlank())
    }
    var showOptionalRpe by rememberSaveable(component.key) {
        mutableStateOf(component.targets?.intensity != null || draft.rpe.isNotBlank())
    }
    PaideuoPanel(highlighted = true) {
        PaideuoStatus("Current exercise · ${result.sets.size} recorded" +
            (target?.let { " of $it sets" } ?: " sets"))
        Text(component.name, style = MaterialTheme.typography.headlineLarge)
        Text(workoutTitle, color = MaterialTheme.colorScheme.onPrimaryContainer)
        if (result.records.isNotEmpty()) {
            Text("✓ Set ${result.records.last().ordinal + 1} recorded · ${result.sets.size} total",
                style = MaterialTheme.typography.titleMedium)
        }
        if (busy) Text("Saving workout change…",
            color = MaterialTheme.colorScheme.onPrimaryContainer)
    }
    SetTracker(result, target, ordinal, !busy, onSelect) { editing = it }
    if (pending) {
        // Do not imply a bodyweight movement needs a weight simply because
        // the history service has no data.
        if (component.targets?.load != null || previousLoad != null || exerciseId != null) PaideuoPanel {
            PaideuoStatus("Last logged load")
            when {
                previousLoadLoading -> Text("Looking up previous completed sessions…",
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                previousLoad != null -> {
                    Text(previousLoad.summary, style = MaterialTheme.typography.titleLarge)
                    Text("${previousLoad.date} · Set ${previousLoad.setNumber}",
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (draft.unit.isNotBlank() && previousLoad.unit != draft.unit) {
                        Text("Previous load uses ${previousLoad.unit}; current entry uses ${draft.unit}.",
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                previousLoadError -> {
                    Text("Previous load unavailable. Check your connection.",
                        color = MaterialTheme.colorScheme.error)
                    WorkoutSecondaryButton("Retry load history", onClick = onRetryPreviousLoad)
                }
                else -> Text("No previous completed load recorded for this exercise.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (exerciseId != null) {
                WorkoutSecondaryButton(
                    if (showLoadHistory) "Hide recent loads" else "Show recent loads",
                    enabled = !busy, onClick = onToggleLoadHistory,
                )
                if (showLoadHistory) {
                    when {
                        recentLoadsLoading -> Text("Loading exercise history…",
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                        recentLoadsError -> Text("Could not load exercise history.",
                            color = MaterialTheme.colorScheme.error)
                        recentLoads.isEmpty() -> Text("No linked completed loads recorded.",
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                        else -> recentLoads.forEach { load ->
                            Text("${load.date} · Set ${load.setNumber} · ${load.summary}",
                                style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
            }
        }
        val prescribed = component.summary().takeIf { it.isNotBlank() } ?: component.name
        if (restMs > 0) {
            val totalSeconds = kotlin.math.ceil(component.targets?.restSeconds ?: 0.0).toLong()
            PaideuoPanel(highlighted = true, horizontalAlignment = Alignment.CenterHorizontally) {
                PaideuoStatus(if (active) "Rest timer" else "Rest timer paused", PaideuoIcon.Clock)
                Box(Modifier.size(168.dp), contentAlignment = Alignment.Center) {
                    if (totalSeconds > 0) {
                        CircularProgressIndicator(
                            progress = { (restMs / (totalSeconds * 1000f)).coerceIn(0f, 1f) },
                            modifier = Modifier.matchParentSize(), color = PaideuoMint, trackColor = PaideuoTrack,
                            strokeWidth = 5.dp,
                        )
                    }
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(formatSeconds((restMs + 999) / 1000), style = MaterialTheme.typography.displayMedium)
                        if (totalSeconds > 0) PaideuoStatus("Of ${formatSeconds(totalSeconds)}")
                    }
                }
            }
            PaideuoPanel {
                PaideuoStatus("Next set")
                Text(component.name, style = MaterialTheme.typography.titleLarge)
                Text(prescribed, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        } else {
            Text("Set ${ordinal + 1}" + (target?.let { " of $it" } ?: ""),
                style = MaterialTheme.typography.titleLarge)
            PaideuoPanel(highlighted = true) {
                PaideuoStatus("Prescribed")
                Text(prescribed, style = MaterialTheme.typography.titleLarge)
                component.targets?.restSeconds?.takeIf { it > 0 }?.let {
                    Text("Rest after set: ${formatSeconds(kotlin.math.ceil(it).toLong())}",
                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                        style = MaterialTheme.typography.bodySmall)
                }
            }
            Text("Your result", style = MaterialTheme.typography.titleLarge)
            PaideuoPanel {
                BoxWithConstraints(Modifier.fillMaxWidth()) {
                    if (maxWidth >= 255.dp && LocalDensity.current.fontScale <= 1.3f) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            SetMeasurementTiles(draft, !busy, showOptionalLoad, Modifier.weight(1f)) { field = it }
                        }
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            SetMeasurementTiles(draft, !busy, showOptionalLoad, Modifier.fillMaxWidth()) { field = it }
                        }
                    }
                }
            }
            if (!showOptionalLoad) {
                WorkoutSecondaryButton("Add load (optional)", enabled = !busy) {
                    showOptionalLoad = true
                    field = SetField.Load
                }
            }
            if (showOptionalRpe) PaideuoPanel {
                Text("Effort (RPE)", style = MaterialTheme.typography.titleMedium)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    (1..10).forEach { score ->
                        PaideuoChoice(score.toString(), draft.rpe.decimalOrNull() == score.toDouble(), !busy,
                            Modifier.widthIn(min = 48.dp).semantics { contentDescription = "RPE $score" },
                        ) { onDraft(draft.copy(rpe = score.toString())) }
                    }
                }
                WorkoutSecondaryButton(
                    if (draft.rpe.isBlank()) "Enter decimal RPE" else "Edit or clear RPE · ${draft.rpe}",
                    enabled = !busy,
                ) { field = SetField.Rpe }
            } else WorkoutSecondaryButton("Add set RPE (optional)", enabled = !busy) {
                showOptionalRpe = true
            }
            if (draft.actual() == null) {
                Text("Check the set values before logging.", color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodySmall)
            }
            Text("Set note · optional", color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelMedium)
            if (noteExpanded) {
                OutlinedTextField(
                    draft.notes,
                    { onDraft(draft.copy(notes = it.take(10_000))) },
                    label = { Text("Set note") },
                    placeholder = { Text("Add a note") },
                    modifier = Modifier.fillMaxWidth(),
                    minLines = 2,
                    maxLines = 4,
                    enabled = !busy,
                )
                WorkoutSecondaryButton("Done editing note", enabled = !busy) {
                    noteExpanded = false
                }
            } else {
                WorkoutSecondaryButton(
                    draft.notes.ifBlank { "Add a note" },
                    enabled = !busy,
                ) { noteExpanded = true }
            }
        }
        if (result.status == ComponentStatus.Pending) {
            WorkoutSecondaryButton(
                if (target != null && result.sets.size < target) "Finish exercise with ${result.sets.size}/$target sets"
                else "Finish exercise · Next",
                enabled = active && !busy,
            ) {
                if (target != null && result.sets.size < target) confirmPartial = true
                else onCompleteExercise()
            }
            if (confirmPartial) AlertDialog(
                onDismissRequest = { confirmPartial = false },
                title = { Text("Finish with unlogged sets?") },
                text = { Text("Only ${result.sets.size} of $target prescribed sets are logged. " +
                    "Finishing moves to the next exercise but does not record the missing sets. " +
                    "Use Log set for each performed set.") },
                confirmButton = {
                    TextButton(onClick = {
                        confirmPartial = false
                        onCompleteExercise()
                    }) { Text("Finish without remaining sets") }
                },
                dismissButton = {
                    TextButton(onClick = { confirmPartial = false }) { Text("Keep logging") }
                },
            )
        }
        if (result.status == ComponentStatus.Complete) {
            Text("Exercise complete · Review or edit recorded sets below.",
                style = MaterialTheme.typography.bodyMedium)
        }
        field?.let { current ->
            key(current) {
                SetFieldSheet(current, draft, onDraft) { field = null }
            }
        }
    } else {
        Text(if (result.status == ComponentStatus.Complete) "Completed" else "Skipped",
            style = MaterialTheme.typography.titleMedium)
    }

    if (result.sets.isNotEmpty()) {
        Text("Recorded sets", style = MaterialTheme.typography.titleMedium)
        result.sets.forEachIndexed { index, set ->
            val number = result.records[index].ordinal + 1
            val load = set.load?.let { "${it.targetNumber()} ${set.unit.orEmpty()}" }
            val values = listOfNotNull(load, set.reps?.let { "$it reps" }, set.rpe?.let { "RPE ${it.targetNumber()}" })
            TextButton(onClick = { editing = index }, enabled = !busy,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                Column(Modifier.fillMaxWidth()) {
                    Text((listOf("Set $number") + values).joinToString(" · "))
                    if (set.notes.isNotBlank()) Text(set.notes,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }

    val editIndex = editing
    val loggedSet = editIndex?.let(result.sets::getOrNull)
    if (editIndex != null && loggedSet != null) {
        ModalBottomSheet(onDismissRequest = { if (!busy) editing = null }) {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text("Edit set ${result.records[editIndex].ordinal + 1}", style = MaterialTheme.typography.titleLarge)
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                key(editIndex) {
                    StrengthSetEditor(loggedSet, enabled = !busy) { value ->
                        WorkoutPrimaryButton("Save changes", !busy && value != null) {
                            value?.let { onEdit(editIndex, it) { editing = null } }
                        }
                    }
                }
                TextButton(onClick = { onDelete(result.records[editIndex].id) { editing = null } }, enabled = !busy) {
                    Text("Delete set", color = MaterialTheme.colorScheme.error)
                }
                TextButton(onClick = { editing = null }, enabled = !busy) { Text("Cancel") }
            }
        }
    }
}

@Composable
private fun SetTracker(
    result: ComponentProgress, target: Long?, ordinal: Int, enabled: Boolean,
    onSelect: (Int) -> Unit, onEdit: (Int) -> Unit,
) {
    val recorded = result.records.mapIndexed { index, record -> record.ordinal to index }.toMap()
    val count = maxOf(ordinal.toLong() + 1, (recorded.keys.maxOrNull() ?: -1).toLong() + 1, target ?: 0)
        .coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
    if (count == 0) return
    val state = rememberLazyListState()
    LaunchedEffect(ordinal, count) {
        val current = minOf(ordinal, count - 1)
        if (current >= 4) state.scrollToItem((current - 2).coerceAtLeast(0))
    }
    LazyRow(state = state, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        items(count) { index ->
            val complete = index in recorded
            val current = index == ordinal
            val label = when {
                complete -> "Set ${index + 1}, completed. Edit set"
                current -> "Set ${index + 1}, current"
                else -> "Set ${index + 1}, upcoming"
            }
            val background = when {
                current -> MaterialTheme.colorScheme.primaryContainer
                complete -> MaterialTheme.colorScheme.surfaceVariant
                else -> MaterialTheme.colorScheme.surface
            }
            val modifier = Modifier.widthIn(min = 48.dp).heightIn(min = 48.dp)
                .semantics { contentDescription = label }
            val content: @Composable () -> Unit = {
                Box(Modifier.padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                    Text(if (complete) "✓ ${index + 1}" else "${index + 1}",
                        style = MaterialTheme.typography.labelLarge,
                        color = when {
                            current -> MaterialTheme.colorScheme.onPrimaryContainer
                            complete -> MaterialTheme.colorScheme.onSurface
                            else -> MaterialTheme.colorScheme.onSurfaceVariant
                        })
                }
            }
            Surface(onClick = {
                recorded[index]?.let(onEdit) ?: onSelect(index)
            }, enabled = enabled, modifier = modifier, shape = MaterialTheme.shapes.medium,
                color = background, content = content)
        }
    }
}

@Composable
private fun SetMeasurementTiles(
    draft: StrengthSetDraft, enabled: Boolean, showLoad: Boolean, modifier: Modifier, onField: (SetField) -> Unit,
) {
    MeasurementTile("Reps", draft.reps, "", enabled, modifier) { onField(SetField.Reps) }
    if (showLoad) MeasurementTile("Load", draft.load, draft.unit, enabled, modifier) { onField(SetField.Load) }
}

@Composable
private fun MeasurementTile(
    label: String, value: String, unit: String, enabled: Boolean, modifier: Modifier, onClick: () -> Unit,
) {
    Surface(onClick = onClick, enabled = enabled, modifier = modifier.heightIn(min = 76.dp),
        shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceVariant) {
        Column(Modifier.padding(8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value.ifBlank { "—" }, style = MaterialTheme.typography.titleLarge,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (unit.isNotBlank()) {
                Text(unit, style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun SetFieldSheet(
    field: SetField, draft: StrengthSetDraft, onDraft: (StrengthSetDraft) -> Unit, close: () -> Unit,
) {
    val requester = remember { FocusRequester() }
    var textReps by rememberSaveable { mutableStateOf(draft.reps.any { !it.isDigit() }) }
    ModalBottomSheet(onDismissRequest = close) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            when (field) {
                SetField.Load -> {
                    Text("Set load", style = MaterialTheme.typography.titleLarge)
                    SetInput("Load", draft.load, KeyboardType.Decimal, Modifier.focusRequester(requester), close) {
                        onDraft(draft.copy(load = it.take(24)))
                    }
                    val load = draft.load.decimalOrNull()?.takeIf(Double::isFinite)
                    if (draft.unit.isNotBlank() && (draft.load.isBlank() || load != null)) {
                        SetAdjustments("load", canDecrease = (load ?: 0.0) > 0) { step ->
                            onDraft(draft.copy(load = ((load ?: 0.0) + step).coerceAtLeast(0.0).targetNumber()))
                        }
                    }
                    Text("Load unit", style = MaterialTheme.typography.labelLarge)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("lb", "kg").forEach { unit ->
                            PaideuoChoice(unit, draft.unit == unit, true, Modifier.weight(1f)) {
                                onDraft(draft.copy(unit = unit))
                            }
                        }
                    }
                    if (draft.unit !in listOf("lb", "kg")) {
                        Text("Choose lb or kg before saving this set.",
                            color = MaterialTheme.colorScheme.error)
                    }
                }
                SetField.Reps -> {
                    Text("Set reps", style = MaterialTheme.typography.titleLarge)
                    SetInput("Reps", draft.reps, if (textReps) KeyboardType.Text else KeyboardType.Number,
                        Modifier.focusRequester(requester), close) {
                        onDraft(draft.copy(reps = it.take(200)))
                    }
                    val reps = draft.reps.toIntOrNull()
                    if (!textReps && (draft.reps.isBlank() || reps != null && reps >= 0)) {
                        SetAdjustments("reps", canDecrease = (reps ?: 0) > 0, canIncrease = reps != Int.MAX_VALUE) { step ->
                            onDraft(draft.copy(reps = ((reps ?: 0) + step).toString()))
                        }
                    }
                    TextButton(onClick = { textReps = !textReps }) {
                        Text(if (textReps) "Use numeric keypad" else "Enter free-form reps")
                    }
                }
                SetField.Rpe -> {
                    Text("Set RPE", style = MaterialTheme.typography.titleLarge)
                    TextButton(onClick = { onDraft(draft.copy(rpe = "")); close() }) { Text("Clear RPE") }
                    SetInput("RPE (decimal)", draft.rpe, KeyboardType.Decimal, Modifier, close) {
                        onDraft(draft.copy(rpe = it.take(12)))
                    }
                }
            }
            TextButton(onClick = close) { Text("Done") }
        }
        LaunchedEffect(field) {
            if (field != SetField.Rpe) requester.requestFocus()
        }
    }
}

@Composable
private fun SetInput(
    label: String, value: String, keyboard: KeyboardType, modifier: Modifier,
    onDone: () -> Unit, onChange: (String) -> Unit,
) {
    OutlinedTextField(value, onChange, label = { Text(label) }, singleLine = true,
        modifier = modifier.fillMaxWidth(), keyboardOptions = KeyboardOptions(
            keyboardType = keyboard, imeAction = ImeAction.Done,
        ), keyboardActions = KeyboardActions(onDone = { onDone() }),
    )
}

@Composable
private fun SetAdjustments(
    label: String, canDecrease: Boolean, canIncrease: Boolean = true, onStep: (Int) -> Unit,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        LargeIconButton(PaideuoIcon.Minus.drawable, "Decrease $label", enabled = canDecrease) { onStep(-1) }
        LargeIconButton(PaideuoIcon.Plus.drawable, "Increase $label", enabled = canIncrease) { onStep(1) }
    }
}
