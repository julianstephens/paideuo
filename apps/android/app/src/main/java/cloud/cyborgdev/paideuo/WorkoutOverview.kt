package cloud.cyborgdev.paideuo

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot
import kotlinx.coroutines.delay

internal data class OverviewProgress(val completed: Long, val total: Long, val unit: String) {
    val label get() = "$completed of $total $unit"
    val fraction get() = completed.toFloat() / total
}

internal fun PrescriptionSnapshot.overviewProgress(progress: WorkoutProgress?): OverviewProgress? {
    val required = components.withIndex().filter { it.value.optional != true }
    if (required.isEmpty()) return null
    val strengthWorkout = sessionType == PrescriptionSnapshot.SessionType.strength &&
        components.all { it.isStrength && it.routine == null }
    if (strengthWorkout && required.all { it.value.setTarget != null }) {
        val completed = required.sumOf { (index, component) ->
            val count = progress?.component(index)?.sets?.size?.toLong() ?: 0L
            count.coerceAtMost(checkNotNull(component.setTarget))
        }
        return OverviewProgress(completed, required.sumOf { checkNotNull(it.value.setTarget) }, "sets")
    }
    val completed = required.count { progress?.component(it.index)?.status == ComponentStatus.Complete }
    return OverviewProgress(completed.toLong(), required.size.toLong(), "components")
}

internal fun WorkoutExecution.canSelectFromOverview() =
    state in listOf(ExecutionState.active, ExecutionState.paused) && !progress.reviewing

internal fun overviewPosition(
    execution: WorkoutExecution?,
    components: List<PrescriptionComponent>,
    openSection: TimerSection?,
): Int? = execution?.takeIf { it.canSelectFromOverview() }?.let {
    it.progress.selected?.takeIf { position -> position in components.indices }
        ?: openSection?.componentPosition(components)
        ?: components.indices.firstOrNull()
}

internal fun overviewAction(execution: WorkoutExecution?, componentName: String?): String =
    when (execution?.state) {
        ExecutionState.finished, ExecutionState.synced -> "View results"
        ExecutionState.active, ExecutionState.paused -> when {
            execution.progress.reviewing -> "Review workout"
            !componentName.isNullOrBlank() -> "Resume $componentName"
            else -> "Continue workout"
        }
        else -> "Start workout"
    }

@Composable
internal fun WorkoutOverview(
    prescription: PrescriptionSnapshot,
    execution: WorkoutExecution?,
    planner: PlannerViewModel,
    status: String?,
    backLabel: String,
    onBack: () -> Unit,
    onOpen: () -> Unit,
    onSelect: ((Int) -> Unit)?,
    position: Int?,
    actionEnabled: Boolean,
    showAction: Boolean = true,
    messages: List<String> = emptyList(),
    error: String? = null,
) {
    val components = prescription.components
    val progress = remember(execution?.id, execution?.progressJson) { execution?.progress }
    val sections = if (execution != null) {
        val flow = remember(execution.id) { planner.observedSections(execution.ownerId, execution.id) }
        flow.collectAsStateWithLifecycle(initialValue = emptyList()).value
    } else emptyList()
    val started = remember(sections, components) {
        sections.mapNotNull { it.componentPosition(components) }.toSet()
    }
    val aggregate = remember(prescription, progress) { prescription.overviewProgress(progress) }
    val elapsed = if (execution != null && execution.state != ExecutionState.ready) {
        overviewElapsed(execution, planner)
    } else null
    val exercises = components.isNotEmpty() && components.all { it.isStrength }
    val meta = listOfNotNull(
        prescription.sessionType.value.titleLabel(),
        workoutDuration(prescription.plannedDurationMin, prescription.plannedDurationMax),
        status,
    ).joinToString(" · ")
    var notesExpanded by rememberSaveable { mutableStateOf(false) }

    Column(Modifier.fillMaxSize().imePadding(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            LargeIconButton(R.drawable.ic_arrow_back, backLabel, onClick = onBack)
            Text(prescription.title, style = MaterialTheme.typography.headlineSmall)
        }
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (aggregate != null || elapsed != null) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            if (aggregate != null) {
                                OverviewStat("Progress", aggregate.label, Modifier.weight(1f))
                            }
                            if (elapsed != null) {
                                OverviewStat("Session time", formatSeconds(elapsed / 1000), Modifier.weight(1f))
                            }
                        }
                    }
                    if (aggregate != null) {
                        LinearProgressIndicator(progress = { aggregate.fraction }, modifier = Modifier.fillMaxWidth())
                    }
                    Text(meta, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (prescription.description.isNotBlank() || prescription.notes.isNotBlank()) {
                        TextButton(onClick = { notesExpanded = !notesExpanded }) {
                            Text(if (notesExpanded) "Hide workout notes" else "Workout notes")
                        }
                        if (notesExpanded) {
                            if (prescription.description.isNotBlank()) Text(prescription.description)
                            if (prescription.notes.isNotBlank()) Text(prescription.notes)
                        }
                    }
                }
            }
            if (components.isNotEmpty()) item {
                Text(if (exercises) "Exercises" else "Components", style = MaterialTheme.typography.titleMedium)
            }
            items(components.indices.toList(), key = { it }) { index ->
                OverviewComponent(
                    components[index], progress?.component(index) ?: ComponentProgress(),
                    current = index == position, started = index in started,
                    showClassification = !exercises,
                    onOpen = onSelect?.let { { it(index) } },
                    navigationEnabled = actionEnabled,
                )
            }
        }
        messages.forEach { Text(it) }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (showAction) {
            WorkoutPrimaryButton(overviewAction(execution, position?.let { components[it].name }), actionEnabled, onOpen)
        }
    }
}

@Composable
private fun OverviewStat(label: String, value: String, modifier: Modifier) {
    Column(modifier) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.titleLarge)
    }
}

@Composable
private fun overviewElapsed(execution: WorkoutExecution, planner: PlannerViewModel): Long {
    var now by remember(execution.id) { mutableStateOf(planner.executionTime()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(execution.id, execution.state, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            now = planner.executionTime()
            while (execution.state == ExecutionState.active) {
                delay(1000)
                now = planner.executionTime()
            }
        }
    }
    return execution.elapsedAt(now)
}

@Composable
private fun OverviewComponent(
    component: PrescriptionComponent,
    result: ComponentProgress,
    current: Boolean,
    started: Boolean,
    showClassification: Boolean,
    onOpen: (() -> Unit)?,
    navigationEnabled: Boolean,
) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    val toggle = { expanded = !expanded }
    val status = when (result.status) {
        ComponentStatus.Complete -> "Completed"
        ComponentStatus.Skipped -> "Skipped"
        ComponentStatus.Pending -> if (started || result.sets.isNotEmpty()) "In progress" else "Not started"
    }
    val target = component.setTarget
    val count = result.sets.size
    val setLabel = when {
        component.isStrength && target != null -> "$count/$target sets"
        count == 1 -> "1 set logged"
        count > 1 -> "$count sets logged"
        else -> null
    }
    val summary = component.summary(compact = true)
    val detailLabel = if (expanded) "Hide details" else "Show details"
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        color = if (current) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(
                    Modifier.weight(1f).heightIn(min = 48.dp)
                        .semantics { selected = current }
                        .clickable(
                            enabled = onOpen == null || navigationEnabled,
                            role = Role.Button,
                            onClickLabel = if (onOpen != null) "Open ${component.name}" else detailLabel,
                            onClick = onOpen ?: toggle,
                        )
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(component.name, style = MaterialTheme.typography.titleMedium)
                    val state = listOfNotNull("Current".takeIf { current }, status, setLabel).joinToString(" · ")
                    Text(state, style = MaterialTheme.typography.bodySmall)
                    if (summary.isNotBlank()) Text(summary, style = MaterialTheme.typography.bodyMedium)
                    val context = listOfNotNull(
                        component.classification?.value?.titleLabel()?.takeIf { showClassification },
                        "Optional".takeIf { component.optional == true },
                        component.routine?.let { "${it.name} · Round ${it.round}" },
                    )
                    if (context.isNotEmpty()) Text(context.joinToString(" · "), style = MaterialTheme.typography.bodySmall)
                    if (target != null && component.isStrength && count > 0) {
                        LinearProgressIndicator(
                            progress = { count.toFloat().div(target).coerceAtMost(1f) },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
                if (onOpen != null) {
                    IconButton(onClick = toggle) {
                        Icon(
                            painterResource(R.drawable.ic_arrow_forward),
                            "$detailLabel for ${component.name}",
                            Modifier.rotate(if (expanded) -90f else 90f),
                        )
                    }
                }
            }
            if (expanded) {
                HorizontalDivider()
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    val fullSummary = component.summary()
                    if (fullSummary.isNotBlank() && fullSummary != summary) Text(fullSummary)
                    for (segment in component.targets?.segments.orEmpty()) {
                        val name = segment.modality?.value?.titleLabel() ?: segment.type.value.titleLabel()
                        Text("$name · ${formatSeconds(segment.durationSeconds)}")
                    }
                    if (component.instructions.isNotBlank()) Text(component.instructions)
                    if (result.sets.isNotEmpty()) Text("Recorded sets", style = MaterialTheme.typography.titleSmall)
                    result.sets.forEachIndexed { index, set ->
                        val values = listOfNotNull(
                            set.load?.let { "${it.targetNumber()} ${set.unit.orEmpty()}".trim() },
                            set.reps?.let { "$it reps" },
                            set.rpe?.let { "RPE ${it.targetNumber()}" },
                        )
                        Text((listOf("Set ${index + 1}") + values).joinToString(" · "))
                    }
                    if (fullSummary == summary && component.targets?.segments.isNullOrEmpty() &&
                        component.instructions.isBlank() && result.sets.isEmpty()) {
                        Text("No additional details")
                    }
                }
            }
        }
    }
}
