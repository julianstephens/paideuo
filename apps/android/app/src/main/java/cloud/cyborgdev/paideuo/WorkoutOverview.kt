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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.stateDescription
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
    recordedProgress: WorkoutProgress? = null,
    onImportHeartRate: (() -> Unit)? = null,
    onHeartRateSync: (() -> Unit)? = null,
    onHeartRateAnalysis: (() -> Unit)? = null,
) {
    val components = prescription.components
    val requiredRecords = prescription.requiredMeasurements.orEmpty().map { "Session: ${sessionMeasurementLabel(it.value)}" } + prescription.components.filter { it.optional != true }.flatMap { component ->
        component.targets?.requiredMeasurements.orEmpty().map { field -> "${component.name}: ${measurementRequirementLabel(field.value)}" } + component.samplingProtocol?.requiredCueMeasurements.orEmpty().map { field -> "${component.name}: ${field.value} at applicable reached cues" }
    }.distinct()
    val progress = remember(execution?.id, execution?.progressJson, recordedProgress) {
        execution?.progress ?: recordedProgress
    }
    val sections = if (execution != null) {
        val flow = remember(execution.id) { planner.observedSections(execution.ownerId, execution.id) }
        flow.collectAsStateWithLifecycle(initialValue = emptyList()).value
    } else emptyList()
    val aggregate = remember(prescription, progress) { prescription.overviewProgress(progress) }
    var timeExpanded by rememberSaveable { mutableStateOf(false) }
    val now = execution?.takeUnless { it.state == ExecutionState.ready }?.let {
        overviewTime(it, planner, timeExpanded)
    }
    val activeMs = if (execution != null && now != null) execution.elapsedAt(now) else null
    val timedWork = if (execution != null && now != null) {
        sections.mapNotNull { section ->
            val index = section.componentPosition(components) ?: return@mapNotNull null
            index.takeIf { components[index].explicitTimer && section.elapsedAt(execution, now) > 0 }
        }.toSet()
    } else emptySet()
    val exercises = components.isNotEmpty() && components.all { it.isStrength }
    val meta = listOfNotNull(
        prescription.sessionType.value.titleLabel(),
        workoutDuration(prescription.plannedDurationMin, prescription.plannedDurationMax),
        status,
    ).joinToString(" · ")
    var notesExpanded by rememberSaveable { mutableStateOf(false) }

    Column(Modifier.fillMaxSize().imePadding(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        PaideuoHeader(backLabel, onBack)
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            item { WorkoutScreenTitle(prescription.title, "Workout overview") }
            item {
                PaideuoPanel(highlighted = true) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        WorkoutTile(prescription.sessionType.value, active = true)
                        Text(meta, Modifier.weight(1f), color = MaterialTheme.colorScheme.onPrimaryContainer)
                    }
                    if (aggregate != null || activeMs != null) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            if (aggregate != null) {
                                OverviewStat("Progress", aggregate.label, Modifier.weight(1f))
                            }
                            if (activeMs != null) {
                                val timeModifier = Modifier.weight(1f)
                                if (execution?.startedAtMs != null) {
                                    Row(
                                        timeModifier.heightIn(min = 48.dp).semantics {
                                            stateDescription = if (timeExpanded) "Expanded" else "Collapsed"
                                        }.clickable(
                                            role = Role.Button,
                                            onClickLabel = if (timeExpanded) "Hide elapsed time" else "Show elapsed time",
                                        ) { timeExpanded = !timeExpanded },
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        OverviewStat("Active time", formatSeconds(activeMs / 1000), Modifier.weight(1f))
                                        DisclosureIcon(timeExpanded)
                                    }
                                } else {
                                    OverviewStat("Active time", formatSeconds(activeMs / 1000), timeModifier)
                                }
                            }
                        }
                    }
                    if (aggregate != null) PaideuoProgress({ aggregate.fraction })
                    if (timeExpanded && now != null) {
                        execution?.wallElapsedAt(now)?.let {
                            Text("Elapsed time · ${formatSeconds(it / 1000)}", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    if (activeMs != null && prescription.exceedsPlannedDuration(activeMs)) {
                        Text("Active time exceeds the planned duration.", style = MaterialTheme.typography.bodySmall)
                    }
                    if (prescription.description.isNotBlank() || prescription.notes.isNotBlank()) {
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 48.dp)
                                .semantics { stateDescription = if (notesExpanded) "Expanded" else "Collapsed" }
                                .clickable(role = Role.Button) { notesExpanded = !notesExpanded },
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("Workout notes", Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
                            DisclosureIcon(notesExpanded)
                        }
                        if (notesExpanded) {
                            if (prescription.description.isNotBlank()) Text(prescription.description)
                            if (prescription.notes.isNotBlank()) Text(prescription.notes)
                        }
                    }
                }
            }
            if (requiredRecords.isNotEmpty() && prescription.optional != true) item {
                PaideuoPanel {
                    Text("Required measurements", style = MaterialTheme.typography.titleMedium)
                    requiredRecords.forEach { Text(it) }
                }
            }
            if (components.isNotEmpty()) item {
                Text(if (exercises) "Exercises" else "Components", style = MaterialTheme.typography.titleMedium)
            }
            items(components.indices.toList(), key = { it }) { index ->
                OverviewComponent(
                    components[index], progress?.component(index) ?: ComponentProgress(),
                    current = index == position, timedWork = index in timedWork,
                    showClassification = !exercises,
                    onOpen = onSelect?.let { { it(index) } },
                    navigationEnabled = actionEnabled,
                    completedWorkout = status.equals("completed", ignoreCase = true) || execution?.state in listOf(ExecutionState.finished, ExecutionState.synced),
                )
            }
        }
        if (onHeartRateAnalysis != null) {
            WorkoutSecondaryButton("View workout heart rate", onClick = onHeartRateAnalysis)
        }
        if (onHeartRateSync != null) {
            WorkoutSecondaryButton("Heart-rate sync and diagnostics", onClick = onHeartRateSync)
        }
        if (onImportHeartRate != null) {
            WorkoutSecondaryButton("Import heart rate from Health Connect", onClick = onImportHeartRate)
        }
        messages.forEach { Text(it) }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (showAction) {
            WorkoutPrimaryButton(overviewAction(execution, position?.let { components[it].name }), actionEnabled, onClick = onOpen)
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
private fun overviewTime(
    execution: WorkoutExecution,
    planner: PlannerViewModel,
    showWallTime: Boolean,
): ExecutionTime {
    var now by remember(execution.id) { mutableStateOf(planner.executionTime()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(execution.id, execution.state, showWallTime, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            now = planner.executionTime()
            while (execution.state == ExecutionState.active || (showWallTime && execution.state == ExecutionState.paused)) {
                delay(1000)
                now = planner.executionTime()
            }
        }
    }
    return now
}

@Composable
private fun OverviewComponent(
    component: PrescriptionComponent,
    result: ComponentProgress,
    current: Boolean,
    timedWork: Boolean,
    showClassification: Boolean,
    onOpen: (() -> Unit)?,
    navigationEnabled: Boolean,
    completedWorkout: Boolean,
) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    val toggle = { expanded = !expanded }
    val target = component.setTarget.takeIf { component.isStrength }
    val count = result.sets.size
    val state = result.outcome?.status?.label ?: if (completedWorkout) "Outcome not recorded" else componentOverviewState(result, target, timedWork, current)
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
                        .semantics {
                            selected = current
                            if (onOpen == null) stateDescription = if (expanded) "Expanded" else "Collapsed"
                        }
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
                    Text(state, style = MaterialTheme.typography.bodySmall,
                        color = if (current) PaideuoMint else MaterialTheme.colorScheme.onSurfaceVariant)
                    result.outcome?.reason?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                    if (summary.isNotBlank()) Text(summary, style = MaterialTheme.typography.bodyMedium)
                    if (result.sets.isNotEmpty() && component.isStrength) {
                        val loads = distinctRecordedLoads(result.sets)
                        if (loads.isNotEmpty()) Text(
                            "Recorded loads · " + loads.take(4).joinToString(" · ") +
                                if (loads.size > 4) " · +${loads.size - 4} more" else "",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    val context = listOfNotNull(
                        component.classification?.value?.titleLabel()?.takeIf { showClassification },
                        "Optional".takeIf { component.optional == true },
                        component.routine?.let { "${it.name} · Round ${it.round}" },
                    )
                    if (context.isNotEmpty()) Text(context.joinToString(" · "), style = MaterialTheme.typography.bodySmall)
                    if (target != null && component.isStrength && count > 0) {
                        PaideuoProgress({ count.toFloat().div(target).coerceAtMost(1f) })
                    }
                }
                if (onOpen != null) {
                    IconButton(
                        onClick = toggle,
                        modifier = Modifier.semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" },
                    ) {
                        DisclosureIcon(expanded, "$detailLabel for ${component.name}")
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
                        Text((listOf("Set ${result.records[index].ordinal + 1L}") + values).joinToString(" · "))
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

@Composable
private fun DisclosureIcon(expanded: Boolean, label: String? = null) {
    Icon(
        painterResource(if (expanded) R.drawable.ic_remove else R.drawable.ic_add),
        contentDescription = label,
    )
}

internal fun componentOverviewState(
    result: ComponentProgress,
    target: Long?,
    timedWork: Boolean,
    current: Boolean,
): String {
    val count = result.sets.size
    val setLabel = when {
        count == 0 -> null
        target != null -> "$count/$target sets"
        count == 1 -> "1 set logged"
        else -> "$count sets logged"
    }
    val status = when {
        result.status == ComponentStatus.Skipped -> "Skipped"
        result.status == ComponentStatus.Complete || (target != null && count.toLong() >= target) -> "Completed"
        count > 0 || timedWork -> "Partial".takeUnless { current && setLabel != null }
        else -> "Not started"
    }
    return listOfNotNull("Current".takeIf { current }, status, setLabel).joinToString(" · ")
}
