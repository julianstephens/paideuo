package cloud.cyborgdev.paideuo

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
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
import java.time.Instant
import java.util.Locale

private data class MeasurementPrompt(
    val eventId: String,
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
    val paused = execution.state == ExecutionState.paused
    val busy = action?.busy == true
    val prescription = remember(execution.prescriptionJson) { execution.prescription }
    val sections = remember(execution.id) { planner.openSection(execution.ownerId, execution.id) }
    val section by sections.collectAsStateWithLifecycle(initialValue = null)
    val measurements = remember(execution.id) { planner.measurementIds(execution.ownerId, execution.id) }
    val savedIds by measurements.collectAsStateWithLifecycle(initialValue = null)
    val componentKey = (section?.target as? SectionTarget.Component)?.key
    val component = prescription.components.firstOrNull { componentKey != null && it.key == componentKey }
    val cues = remember(component) { component?.let(::WorkoutCues) }
    var now by remember(execution.id) { mutableStateOf(planner.executionTime()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(execution.id, active, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            now = planner.executionTime()
            while (active) {
                delay(250)
                now = planner.executionTime()
            }
        }
    }
    val view = LocalView.current
    DisposableEffect(view, active) {
        val previous = view.keepScreenOn
        if (active) view.keepScreenOn = true
        onDispose { view.keepScreenOn = previous }
    }

    val openSection = section
    val sectionSeconds = openSection?.elapsedAt(execution, now)?.div(1000)
    val phases = cues?.phases.orEmpty()
    val phaseIndex = phases.indexOfFirst { sectionSeconds != null && sectionSeconds in it.start until it.end }
    val phase = phases.getOrNull(phaseIndex)
    val nextPhase = phase?.let { phases.getOrNull(phaseIndex + 1) }
    val duePrompt = if (active && openSection != null && component != null && componentKey != null &&
        cues != null && sectionSeconds != null
    ) {
        cues.due(sectionSeconds)?.let { cue ->
            val cueSeconds = cues.workSeconds(cue.seconds)
            MeasurementPrompt(
                "${openSection.id}:${cue.seconds}", cue, componentKey, component.name, openSection.startedAtMs,
                if (cue.bout != null) cueSeconds else cues.workSeconds(sectionSeconds), cueSeconds,
            )
        }
    } else null
    var prompt by remember(execution.id) { mutableStateOf<MeasurementPrompt?>(null) }
    var dismissed by rememberSaveable(execution.id) { mutableStateOf<String?>(null) }
    LaunchedEffect(duePrompt?.eventId, savedIds, prompt?.eventId) {
        val saved = savedIds ?: return@LaunchedEffect
        if (prompt?.eventId?.let(saved::contains) == true) prompt = null
        if (prompt == null && duePrompt != null && duePrompt.eventId != dismissed && duePrompt.eventId !in saved) {
            prompt = duePrompt
        }
    }

    val measurement = prompt
    if (measurement != null) {
        val skip = {
            dismissed = measurement.eventId
            prompt = null
        }
        BackHandler(enabled = !busy, onBack = skip)
        MeasurementScreen(measurement, busy, action?.error, skip) { payload ->
            planner.saveMeasurement(execution, measurement.eventId, payload)
        }
        return
    }

    var menu by rememberSaveable { mutableStateOf(false) }
    var details by rememberSaveable { mutableStateOf(false) }
    var confirmFinish by rememberSaveable { mutableStateOf(false) }
    var confirmReset by rememberSaveable(execution.id) { mutableStateOf(false) }
    val change = { state: ExecutionState -> planner.changeExecution(execution.sessionId, execution.id, state) }
    val timedComponents = remember(prescription) { prescription.components.filter { !it.key.isNullOrBlank() } }
    val componentIndex = timedComponents.indexOfFirst { componentKey != null && it.key == componentKey }
    val nextComponent = timedComponents.getOrNull(componentIndex + 1).takeIf { componentIndex >= 0 }
    val elapsed = execution.elapsedAt(now) / 1000
    val phaseSeconds = phase?.let { (sectionSeconds ?: 0) - it.start }
    val phaseDuration = phase?.let { it.end - it.start }

    FullScreenControls(
        title = "Workout timer",
        onBack = onBack,
        content = {
            Text(prescription.title, style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
            Text(
                when {
                    paused -> "Workout paused"
                    execution.state == ExecutionState.finished -> "Workout finished · Saved on this device"
                    execution.state == ExecutionState.synced -> "Workout synced"
                    phase != null -> listOfNotNull(component?.name, phase.title()).joinToString(" · ")
                    component != null -> component.name
                    else -> "Workout in progress"
                },
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
            LargeValue(formatSeconds(phaseSeconds ?: sectionSeconds ?: elapsed))
            if (phaseDuration != null && phaseSeconds != null) {
                Text("of ${formatSeconds(phaseDuration)}", color = MaterialTheme.colorScheme.onSurfaceVariant)
                LinearProgressIndicator(
                    progress = { (phaseSeconds.toFloat() / phaseDuration).coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth(),
                    trackColor = MaterialTheme.colorScheme.outlineVariant,
                )
            }
            if (openSection != null) Text("Workout time ${formatSeconds(elapsed)}")
        },
        controls = {
            action?.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            val next = nextPhase?.title() ?: nextComponent?.name
            if (next != null) Text("Next · $next", color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (active || paused) {
                Button(
                    onClick = { change(if (active) ExecutionState.paused else ExecutionState.active) },
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp),
                    shape = MaterialTheme.shapes.extraLarge,
                ) { Text(if (active) "Pause workout" else "Resume workout") }
            }
            if (active && timedComponents.isNotEmpty()) {
                OutlinedButton(
                    onClick = {
                        val onlyComponent = timedComponents.singleOrNull()
                        when {
                            openSection != null && nextComponent != null -> planner.startSection(
                                execution, checkNotNull(nextComponent.key), nextComponent.name, openSection.id,
                            )
                            openSection != null -> planner.stopSection(execution, openSection)
                            onlyComponent != null ->
                                planner.startSection(execution, checkNotNull(onlyComponent.key), onlyComponent.name)
                            else -> menu = true
                        }
                    },
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
                    shape = MaterialTheme.shapes.extraLarge,
                ) {
                    Text(
                        when {
                            nextComponent != null -> "Next component"
                            openSection != null -> "End section"
                            else -> "Time a section"
                        },
                    )
                }
                if (openSection != null && timedComponents.size > 1) {
                    TextButton(
                        onClick = { menu = true },
                        enabled = !busy,
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("Change component") }
                }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    if (openSection != null && nextComponent != null) {
                        DropdownMenuItem(
                            text = { Text("End section") },
                            onClick = {
                                menu = false
                                planner.stopSection(execution, openSection)
                            },
                        )
                    }
                    timedComponents.filter { it.key != componentKey }.forEach { item ->
                        DropdownMenuItem(
                            text = { Text(item.name) },
                            onClick = {
                                menu = false
                                planner.startSection(execution, checkNotNull(item.key), item.name, openSection?.id)
                            },
                        )
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = { details = true }) { Text("Workout details") }
                if (active || paused) {
                    TextButton(onClick = { confirmFinish = true }, enabled = !busy) { Text("Finish workout") }
                }
            }
            if (active || paused) {
                TextButton(
                    onClick = { confirmReset = true },
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("Reset workout") }
            }
        },
    )

    if (details) {
        AlertDialog(
            onDismissRequest = { details = false },
            title = { Text(prescription.title) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (prescription.description.isNotBlank()) Text(prescription.description)
                    if (prescription.notes.isNotBlank()) Text(prescription.notes)
                    prescription.components.forEach {
                        Text(it.name, style = MaterialTheme.typography.titleMedium)
                        if (it.instructions.isNotBlank()) Text(it.instructions)
                    }
                }
            },
            confirmButton = { TextButton(onClick = { details = false }) { Text("Done") } },
        )
    }
    if (confirmReset) {
        AlertDialog(
            onDismissRequest = { confirmReset = false },
            title = { Text("Reset workout?") },
            text = { Text("This clears the timer, recorded sections, and measurements from this attempt. You can start the scheduled workout again.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmReset = false
                    planner.resetExecution(execution)
                }) { Text("Reset workout", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmReset = false }) { Text("Keep workout") } },
        )
    }

    if (confirmFinish) {
        AlertDialog(
            onDismissRequest = { confirmFinish = false },
            title = { Text("Finish workout?") },
            confirmButton = {
                Button(onClick = {
                    confirmFinish = false
                    change(ExecutionState.finished)
                }) { Text("Finish workout") }
            },
            dismissButton = { TextButton(onClick = { confirmFinish = false }) { Text("Keep workout open") } },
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
                    OutlinedButton(
                        onClick = { watts = ((power ?: 0) - 5).coerceAtLeast(0).toString() },
                        modifier = Modifier.heightIn(min = 56.dp).semantics { contentDescription = "Decrease watts" },
                        enabled = !busy,
                        shape = MaterialTheme.shapes.extraLarge,
                    ) { Text("−") }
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
                    OutlinedButton(
                        onClick = { watts = ((power ?: 0) + 5).coerceAtMost(10_000).toString() },
                        modifier = Modifier.heightIn(min = 56.dp).semantics { contentDescription = "Increase watts" },
                        enabled = !busy,
                        shape = MaterialTheme.shapes.extraLarge,
                    ) { Text("+") }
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

private fun WorkoutPhase.title() = when (type.value) {
    "work" -> "Work interval $bout"
    "recovery" -> "Recovery"
    "warmup" -> "Warm-up"
    else -> "Cool-down"
}

private fun formatSeconds(seconds: Long): String =
    if (seconds < 3600) String.format(Locale.getDefault(), "%02d:%02d", seconds / 60, seconds % 60)
    else String.format(Locale.getDefault(), "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
