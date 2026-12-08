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
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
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
import java.time.Instant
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
                "${currentSection.id}:${cue.seconds}", currentSection.id, cue, key, component.name, currentSection.startedAtMs,
                if (cue.bout != null) cueSeconds else cues.workSeconds(sectionMs / 1000), cueSeconds,
            )
        }
    } else null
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
            if (pendingJump == position) close()
            if (!busy && action?.error != null) pendingJump = null
        }
        val allSections by remember(execution.id) { planner.observedSections(execution.ownerId, execution.id) }
            .collectAsStateWithLifecycle(initialValue = emptyList())
        val inProgress = remember(allSections, components) {
            allSections.mapNotNull { it.componentPosition(components) }.toSet()
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            LargeIconButton(R.drawable.ic_arrow_back, "Back to workout", onClick = close)
            action?.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            val jump: ((Int) -> Unit)? = if (busy) null else { index ->
                if (index == position) close()
                else {
                    pendingJump = index
                    planner.selectComponent(execution, index)
                }
            }
            PrescriptionOverview(prescription, progress, position, jump, inProgress = inProgress)
        }
        return
    }

    val measurement = prompt
    if (measurement != null && active && measurement.sectionId == currentSection?.id) {
        val skip = {
            dismissed = measurement.eventId
            prompt = null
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
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
            IconButton(onClick = onBack, modifier = Modifier.semantics { contentDescription = "Back to workout" }) {
                Icon(painterResource(R.drawable.ic_arrow_back), null)
            }
            Column(Modifier.weight(1f).padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    prescription.title.uppercase(Locale.getDefault()),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (component != null) {
                    Text(
                        "${position + 1} of ${components.size} ${if (exercises) "exercises" else "components"}",
                        style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
                    )
                }
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(if (active) "ELAPSED" else "PAUSED", style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(formatSeconds(elapsed / 1000), style = MaterialTheme.typography.headlineSmall)
            }
        }
        if (component != null) {
            LinearProgressIndicator(
                progress = { (position + 1).toFloat() / components.size },
                modifier = Modifier.fillMaxWidth(),
            )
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
                        if (component.instructions.isNotBlank()) Text(component.instructions)
                    }
                    when {
                        component.isStrength -> {
                            var draft by remember(execution.id, position, result.sets.size) {
                                mutableStateOf(component.nextSetDraft(result))
                            }
                            StrengthWorkspace(
                                component, result, draft, active, busy, restMs, action?.error,
                                onDraft = {
                                    draft = it
                                    planner.saveSetDraft(execution, position, it)
                                },
                                onEdit = { ordinal, set, done -> planner.editSet(execution, position, ordinal, set, done) },
                                onEndRest = { planner.endRest(execution) },
                                onCompleteSet = { planner.recordSet(execution, position, result.sets.size, it) },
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
                                WorkoutPrimaryButton("Complete component", enabled) {
                                    planner.completeComponent(execution, position)
                                }
                            }
                        }
                        else -> WorkoutPrimaryButton("Complete component", enabled) {
                            planner.completeComponent(execution, position)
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
    var talk by rememberSaveable(prompt.eventId) { mutableStateOf<String?>(null) }
    val power = watts.toIntOrNull()?.takeIf { it in 0..10_000 }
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
                        watts = ((power ?: 0) - 5).coerceAtLeast(0).toString()
                    }
                    OutlinedTextField(
                        value = watts,
                        onValueChange = { watts = it },
                        modifier = Modifier.weight(1f),
                        enabled = !busy,
                        label = { Text("Watts") },
                        isError = invalidWatts,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                    )
                    LargeIconButton(R.drawable.ic_add, "Increase watts", enabled = !busy) {
                        watts = ((power ?: 0) + 5).coerceAtMost(10_000).toString()
                    }
                }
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
                        put("sectionStartedAt", Instant.ofEpochMilli(prompt.sectionStartMs).toString())
                        put("elapsedSeconds", prompt.elapsedSeconds)
                        put("cueSeconds", prompt.cueSeconds)
                        prompt.cue.bout?.let { put("bout", it) }
                        prompt.cue.minute?.let { put("minute", it) }
                        prompt.cue.phase?.let { put("phase", it) }
                        power?.let { put("watts", it) }
                        talk?.let { put("talk", it) }
                    })
                },
                enabled = !busy && !invalidWatts && (power != null || talk != null),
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
            Column(
                Modifier.fillMaxWidth().padding(vertical = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) { content() }
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) { controls() }
        }
    }
}

@Composable
private fun LargeValue(value: String) {
    Text(
        value,
        textAlign = TextAlign.Center,
        style = MaterialTheme.typography.displayMedium.merge(TextStyle(fontFeatureSettings = "tnum", fontSize = 52.sp)),
    )
}

internal fun formatSeconds(seconds: Long): String =
    if (seconds < 3600) String.format(Locale.getDefault(), "%02d:%02d", seconds / 60, seconds % 60)
    else String.format(Locale.getDefault(), "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
