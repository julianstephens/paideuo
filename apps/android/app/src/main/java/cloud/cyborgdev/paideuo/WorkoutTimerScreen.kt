package cloud.cyborgdev.paideuo

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.Locale

private data class MeasurementPrompt(
    val eventId: String,
    val sectionId: String,
    val cue: MeasurementCue,
    val componentKey: String,
    val componentName: String,
    val sectionStartMs: Long,
    val elapsedSeconds: Long,
    val cueSeconds: Long,
)

@Composable
internal fun WorkoutTimerScreen(
    execution: WorkoutExecution,
    action: ExecutionActionState?,
    planner: PlannerViewModel,
    onBack: () -> Unit,
) {
    val active = execution.state == ExecutionState.active
    val busy = action?.busy == true
    val prescription = remember(execution.prescriptionJson) { execution.prescription }
    val progress = remember(execution.progressJson) { execution.progress }
    if (progress.reviewing || execution.state in listOf(ExecutionState.finished, ExecutionState.synced)) {
        WorkoutReviewScreen(execution, progress, action, planner, onBack)
        return
    }

    val sections = remember(execution.id) { planner.openSection(execution.ownerId, execution.id) }
    val section by sections.collectAsStateWithLifecycle(initialValue = null)
    val historyFlow = remember(execution.id) { planner.observedSections(execution.ownerId, execution.id) }
    val history by historyFlow.collectAsStateWithLifecycle(initialValue = emptyList())
    val measurementIds = remember(execution.id) { planner.measurementIds(execution.ownerId, execution.id) }
    val savedIds by measurementIds.collectAsStateWithLifecycle(initialValue = null)
    val components = prescription.components
    val position = progress.selected ?: section?.componentPosition(components) ?: 0
    val component = components.getOrNull(position)
    val currentSection = section?.takeIf { it.componentPosition(components) == position }
    val cues = remember(component) { component?.takeIf { it.isAerobic }?.let(::WorkoutCues) }
    val elapsedNow = remember(execution.id) { mutableStateOf(planner.executionTime()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(execution.id, execution.state, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            elapsedNow.value = planner.executionTime()
            while (active) {
                delay(250)
                elapsedNow.value = planner.executionTime()
            }
        }
    }
    val view = LocalView.current
    DisposableEffect(view, active) {
        val previous = view.keepScreenOn
        if (active) view.keepScreenOn = true
        onDispose { view.keepScreenOn = previous }
    }

    val now = elapsedNow.value
    val elapsed = execution.elapsedAt(now)
    val sectionMs = currentSection?.elapsedAt(execution, now)
    val key = component?.key?.takeIf(String::isNotBlank)
    val due = if (active && currentSection != null && component != null && key != null && cues != null && sectionMs != null) {
        cues.due(sectionMs / 1000)?.let { cue ->
            val cueSeconds = cues.workSeconds(cue.seconds)
            MeasurementPrompt(
                cues.eventId(currentSection.id, key, cue), currentSection.id, cue, key, component.name, currentSection.startedAtMs,
                if (cue.bout != null) cueSeconds else cues.workSeconds(sectionMs / 1000), cueSeconds,
            )
        }
    } else null
    val opportunities = if (component != null && key != null && cues != null) {
        history.filter { it.componentPosition(components) == position }.flatMap { recorded ->
            cues.available(recorded.elapsedAt(execution, now) / 1000).map { cue ->
                val seconds = cues.workSeconds(cue.seconds)
                MeasurementPrompt(cues.eventId(recorded.id, key, cue), recorded.id, cue, key, component.name,
                    recorded.startedAtMs, seconds, seconds)
            }
        }.distinctBy { it.eventId }
    } else emptyList()
    var manualPrompt by remember(execution.id, position) { mutableStateOf<MeasurementPrompt?>(null) }
    var overview by rememberSaveable(execution.id) { mutableStateOf(false) }
    var pendingJump by rememberSaveable(execution.id) { mutableStateOf<Int?>(null) }
    var prompt by remember(execution.id) { mutableStateOf<MeasurementPrompt?>(null) }
    var dismissed by rememberSaveable(execution.id) { mutableStateOf<String?>(null) }
    LaunchedEffect(due?.eventId, savedIds, currentSection?.id, active, overview) {
        if (!active || prompt?.sectionId != currentSection?.id) prompt = null
        val saved = savedIds ?: return@LaunchedEffect
        if (prompt?.eventId?.let(saved::contains) == true) prompt = null
        if (!overview && prompt == null && due != null && due.eventId != dismissed && due.eventId !in saved) {
            prompt = due
        }
    }

    if (overview) {
        val close = {
            overview = false
            pendingJump = null
        }
        BackHandler(onBack = close)
        LaunchedEffect(position, busy, action?.error, pendingJump) {
            if (!busy && pendingJump != null) {
                if (action?.error != null) pendingJump = null
                else if (pendingJump == position) close()
            }
        }
        WorkoutOverview(
            prescription = prescription,
            execution = execution,
            planner = planner,
            status = if (active) "In progress" else "Paused",
            backLabel = "Back to workout",
            onBack = close,
            onOpen = close,
            onSelect = { index ->
                if (index == position) close()
                else {
                    pendingJump = index
                    planner.selectComponent(execution, index)
                }
            },
            position = position.takeIf { it in components.indices },
            actionEnabled = !busy && pendingJump == null,
            error = action?.error,
        )
        return
    }

    val measurement = manualPrompt ?: prompt
    if (measurement != null) {
        val skip = {
            dismissed = measurement.eventId
            prompt = null
            manualPrompt = null
        }
        LaunchedEffect(measurement.eventId, savedIds) {
            if (savedIds?.contains(measurement.eventId) == true) skip()
        }
        BackHandler(enabled = !busy, onBack = { skip() })
        MeasurementScreen(measurement, busy, action?.error, { skip() }) { payload ->
            planner.saveMeasurement(execution, measurement.eventId, payload)
        }
        return
    }

    var menu by rememberSaveable(execution.id) { mutableStateOf(false) }
    var confirmReset by rememberSaveable(execution.id) { mutableStateOf(false) }
    val scroll = key(execution.id, position) { rememberScrollState() }
    val exercises = components.all { it.isStrength }
    Column(Modifier.fillMaxSize().imePadding().padding(4.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        PaideuoPanel(highlighted = true) {
            Row(
                Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                LargeIconButton(R.drawable.ic_arrow_back, "Back to workout", onClick = onBack)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(prescription.title, style = MaterialTheme.typography.titleMedium)
                    if (component != null) {
                        Text(
                            "${position + 1} of ${components.size} ${if (exercises) "exercises" else "components"}",
                            style = MaterialTheme.typography.bodySmall, color = PaideuoPale,
                        )
                    }
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(if (active) "Elapsed" else "Paused", style = MaterialTheme.typography.labelMedium,
                        color = PaideuoPale)
                    Text(formatSeconds(elapsed / 1000), style = MaterialTheme.typography.headlineSmall.copy(
                        fontFeatureSettings = "tnum",
                    ), color = PaideuoMint)
                }
            }
            if (component != null) PaideuoProgress({ (position + 1).toFloat() / components.size })
        }
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (component != null) {
                val result = progress.component(position)
                val enabled = active && !busy
                val restMs = ((progress.restUntilMs ?: 0) - elapsed).coerceAtLeast(0)
                key(position) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(component.name, style = MaterialTheme.typography.headlineMedium)
                        val summary = component.summary()
                        if (summary.isNotBlank()) Text(summary, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (component.isMobility && component.targets?.workSeconds == null) {
                            component.targets?.repetitions?.let { Text("Target · $it rounds") }
                        }
                        if (component.instructions.isNotBlank()) Text(component.instructions)
                    }
                    when {
                        component.isStrength -> {
                            var draft by remember(execution.id, position, result.records) {
                                mutableStateOf(component.nextSetDraft(result))
                            }
                            val eventId = remember(execution.id, position, result.records, draft.ordinal) {
                                java.util.UUID.randomUUID().toString()
                            }
                            StrengthWorkspace(
                                component, result, draft, active, busy, restMs, action?.error,
                                onDraft = {
                                    draft = it
                                    planner.saveSetDraft(execution, position, it)
                                },
                                onSelect = { ordinal ->
                                    draft = component.nextSetDraft(result, ordinal)
                                    planner.saveSetDraft(execution, position, draft)
                                },
                                onDelete = { id, done -> planner.deleteSet(execution, position, id, done) },
                                onEdit = { ordinal, set, done -> planner.editSet(execution, position, ordinal, set, done) },
                                onEndRest = { planner.endRest(execution) },
                                onCompleteSet = { planner.recordSet(execution, position, draft.ordinal, it, eventId) },
                                onCompleteExercise = { planner.completeComponent(execution, position) },
                            )
                        }
                        result.status == ComponentStatus.Complete ->
                            Text("Completed", style = MaterialTheme.typography.titleMedium)
                        result.status == ComponentStatus.Skipped ->
                            Text("Skipped", style = MaterialTheme.typography.titleMedium)
                        component.explicitTimer -> {
                            TimedControls(component, cues?.phases.orEmpty(), sectionMs)
                            if (sectionMs == null) {
                                WorkoutPrimaryButton("Start", enabled) { planner.startComponent(execution, position) }
                            } else {
                                WorkoutPrimaryButton("Stop timer", enabled) { planner.stopComponent(execution, position) }
                            }
                            TextButton(onClick = { planner.completeComponent(execution, position) }, enabled = enabled) {
                                Text("Complete component")
                            }
                        }
                        else -> WorkoutPrimaryButton("Complete component", enabled) {
                            planner.completeComponent(execution, position)
                        }
                    }
                    if (component.explicitTimer && result.status != ComponentStatus.Skipped) {
                        var editActuals by rememberSaveable { mutableStateOf(false) }
                        TextButton(onClick = { editActuals = !editActuals }, enabled = !busy) {
                            Text(if (editActuals) "Close measurements" else "Edit duration, rounds and notes")
                        }
                        if (editActuals) {
                            val timedMinutes = history.filter { it.componentPosition(components) == position }
                                .recordedMinutes(execution, now)
                            ComponentActualEditor(result, !busy, true, component.isAerobic, timedMinutes) { value ->
                                WorkoutPrimaryButton("Save measurements", !busy && value != null) {
                                    value?.let { planner.updateComponent(execution, position, it) { editActuals = false } }
                                }
                            }
                        }
                    }
                    if (cues != null && key != null) {
                        var showOpportunities by rememberSaveable { mutableStateOf(false) }
                        val open = opportunities.filter { savedIds?.contains(it.eventId) == false }
                        if (open.isNotEmpty()) {
                            TextButton(onClick = { showOpportunities = !showOpportunities }, enabled = !busy) {
                                Text("Measurement opportunities (${open.size})")
                            }
                            if (showOpportunities) open.forEach { opportunity ->
                                val label = opportunity.cue.bout?.let { "Interval $it · " }.orEmpty()
                                TextButton(onClick = { manualPrompt = opportunity }, enabled = !busy) {
                                    Text("$label${formatSeconds(opportunity.elapsedSeconds)}")
                                }
                            }
                        }
                        val latest = currentSection ?: history.lastOrNull { it.componentPosition(components) == position }
                        if (latest != null && cues.kind?.value in listOf("cycling_continuous", "cycling_endurance")) {
                            val seconds = cues.workSeconds(latest.elapsedAt(execution, now) / 1000)
                            TextButton(enabled = !busy && seconds <= 21_600, onClick = {
                                manualPrompt = MeasurementPrompt(java.util.UUID.randomUUID().toString(), latest.id,
                                    MeasurementCue(seconds, power = true, talk = true), key, component.name,
                                    latest.startedAtMs, seconds, 0)
                            }) { Text("Enter observation") }
                        }
                    }
                }
            }
        }
        action?.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (!active) {
            WorkoutPrimaryButton("Resume workout", !busy) {
                planner.changeExecution(execution.sessionId, execution.id, ExecutionState.active, execution.scheduledDate)
            }
        }
        if (component != null) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(enabled = !busy && position > 0, onClick = { planner.selectComponent(execution, position - 1) }) {
                    Icon(painterResource(R.drawable.ic_arrow_back), null, Modifier.size(18.dp))
                    Spacer(Modifier.size(4.dp))
                    Text("Previous")
                }
                TextButton(enabled = !busy && position < components.lastIndex,
                    onClick = { planner.selectComponent(execution, position + 1) }) {
                    Text("Next ${if (exercises) "exercise" else "component"}")
                    Spacer(Modifier.size(4.dp))
                    Icon(painterResource(R.drawable.ic_arrow_forward), null, Modifier.size(18.dp))
                }
            }
        }
        HorizontalDivider()
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { overview = true }) { Text("Overview") }
            Box {
                TextButton(onClick = { menu = true }) { Text("Session options") }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    if (active) {
                        DropdownMenuItem(text = { Text("Pause workout") }, enabled = !busy, onClick = {
                            menu = false
                            planner.changeExecution(execution.sessionId, execution.id,
                                ExecutionState.paused, execution.scheduledDate)
                        })
                    }
                    DropdownMenuItem(text = { Text("Finish workout") }, enabled = !busy, onClick = {
                        menu = false
                        planner.beginReview(execution)
                    })
                    DropdownMenuItem(text = { Text("Reset workout") }, enabled = !busy, onClick = {
                        menu = false
                        confirmReset = true
                    })
                }
            }
        }
    }
    if (confirmReset) {
        AlertDialog(
            onDismissRequest = { confirmReset = false },
            title = { Text("Reset workout?") },
            text = { Text("This clears the timer, sets, recorded sections, and measurements from this attempt.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmReset = false
                    planner.resetExecution(execution)
                }) {
                    Text("Reset workout", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { confirmReset = false }) { Text("Keep workout") } },
        )
    }
}

@Composable
private fun MeasurementScreen(
    prompt: MeasurementPrompt,
    busy: Boolean,
    error: String?,
    onSkip: () -> Unit,
    onSave: (JsonObject) -> Unit,
) {
    var watts by rememberSaveable(prompt.eventId) { mutableStateOf("") }
    var rpm by rememberSaveable(prompt.eventId) { mutableStateOf("") }
    var resistance by rememberSaveable(prompt.eventId) { mutableStateOf("") }
    val cadence = rpm.decimalOrNull()?.takeIf { it in 0.0..1000.0 }
    val bikeResistance = resistance.decimalOrNull()?.takeIf { it in 0.0..10000.0 }
    val invalidBike = (rpm.isNotBlank() && cadence == null) || (resistance.isNotBlank() && bikeResistance == null)
    val bikeFields = prompt.cue.bikeFields
    var talk by rememberSaveable(prompt.eventId) { mutableStateOf<String?>(null) }
    val power = watts.decimalOrNull()?.takeIf { it in 0.0..10_000.0 }
    val invalidWatts = watts.isNotBlank() && power == null
    FullScreenControls(
        title = if (prompt.cue.bout == null) "Workout measurement" else "Interval measurement",
        onBack = onSkip,
        navigationLabel = "Skip",
        navigationEnabled = !busy,
        content = {
            Text(prompt.componentName, textAlign = TextAlign.Center)
            prompt.cue.bout?.let { Text("Interval $it", color = MaterialTheme.colorScheme.onSurfaceVariant) }
            if (prompt.cue.power) {
                Text("Power · Watts", color = MaterialTheme.colorScheme.onSurfaceVariant)
                LargeValue(watts.ifBlank { "—" })
            }
            if (prompt.cue.talk) Text("Talk test", style = MaterialTheme.typography.headlineMedium)
        },
        controls = {
            if (prompt.cue.power) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    LargeIconButton(R.drawable.ic_remove, "Decrease watts", enabled = !busy) {
                        watts = ((power ?: 0.0) - 5).coerceAtLeast(0.0).targetNumber()
                    }
                    OutlinedTextField(
                        value = watts,
                        onValueChange = { watts = it.take(12) },
                        modifier = Modifier.weight(1f),
                        enabled = !busy,
                        label = { Text("Watts") },
                        isError = invalidWatts,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                    )
                    LargeIconButton(R.drawable.ic_add, "Increase watts", enabled = !busy) {
                        watts = ((power ?: 0.0) + 5).coerceAtMost(10_000.0).targetNumber()
                    }
                }
            }
            if (bikeFields) {
                OutlinedTextField(rpm, { rpm = it.take(12) }, label = { Text("Cadence (RPM)") }, enabled = !busy, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                OutlinedTextField(resistance, { resistance = it.take(12) }, label = { Text("Resistance") }, enabled = !busy, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            }
            if (prompt.cue.talk) {
                listOf("POS" to "Comfortable", "EQ" to "Borderline", "NEG" to "Difficult").forEach { (value, label) ->
                    val modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)
                    if (talk == value) {
                        Button(
                            onClick = { talk = null }, modifier = modifier, enabled = !busy,
                            shape = MaterialTheme.shapes.extraLarge,
                        ) { Text(label) }
                    } else {
                        OutlinedButton(
                            onClick = { talk = value }, modifier = modifier, enabled = !busy,
                            shape = MaterialTheme.shapes.extraLarge,
                        ) { Text(label) }
                    }
                }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            Button(
                onClick = {
                    onSave(buildJsonObject {
                        put("componentKey", prompt.componentKey)
                        put("sectionStartedAt", prompt.sectionStartMs)
                        put("sectionId", prompt.sectionId)
                        put("elapsedSeconds", prompt.elapsedSeconds)
                        if (prompt.cueSeconds > 0) put("cueSeconds", prompt.cueSeconds)
                        prompt.cue.bout?.let { put("bout", it) }
                        prompt.cue.minute?.let { put("minute", it) }
                        prompt.cue.phase?.let { put("phase", it) }
                        power?.let { put("watts", it) }
                        talk?.let { put("talk", it) }
                        cadence?.let { put("rpm", it) }
                        bikeResistance?.let { put("resistance", it) }
                    })
                },
                enabled = !busy && !invalidWatts && !invalidBike &&
                    (power != null || talk != null || cadence != null || bikeResistance != null),
                modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp),
                shape = MaterialTheme.shapes.extraLarge,
            ) { Text("Save measurement") }
        },
    )
}

@Composable
private fun FullScreenControls(
    title: String,
    onBack: () -> Unit,
    navigationLabel: String = "Schedule",
    navigationEnabled: Boolean = true,
    content: @Composable () -> Unit,
    controls: @Composable () -> Unit,
) {
    BoxWithConstraints(Modifier.fillMaxSize().imePadding()) {
        val screenHeight = maxHeight
        Column(
            modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).heightIn(min = screenHeight),
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                TextButton(onClick = onBack, enabled = navigationEnabled) { Text(navigationLabel) }
            }
            PaideuoPanel(
                Modifier.padding(vertical = 16.dp),
                highlighted = true,
                horizontalAlignment = Alignment.CenterHorizontally,
                content = { content() },
            )
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) { controls() }
        }
    }
}

@Composable
private fun LargeValue(value: String) {
    Text(
        value,
        textAlign = TextAlign.Center,
        color = PaideuoMint,
        style = MaterialTheme.typography.displayMedium.merge(TextStyle(fontFeatureSettings = "tnum", fontSize = 52.sp)),
    )
}

internal fun formatSeconds(seconds: Long): String =
    if (seconds < 3600) String.format(Locale.getDefault(), "%02d:%02d", seconds / 60, seconds % 60)
    else String.format(Locale.getDefault(), "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
