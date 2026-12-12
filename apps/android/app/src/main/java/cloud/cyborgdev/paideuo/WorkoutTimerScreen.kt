package cloud.cyborgdev.paideuo

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.Locale

internal data class MeasurementPrompt(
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
    requestedObservation: String? = null,
    onObservationOpened: () -> Unit = {},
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
    var definitionLoaded by remember(execution.ownerId, component?.exerciseId) { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(execution.ownerId, component?.exerciseId, component?.isStrength) {
        val id = component?.exerciseId ?: return@LaunchedEffect
        if (!component.isStrength) return@LaunchedEffect
        definitionLoaded = try {
            planner.trainingLog.exerciseIsLoaded(execution.ownerId, id)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }
    }
    val loadHistoryEnabled = component?.isStrength == true && showStrengthLoadHistory(
        component.exerciseId, definitionLoaded, component.targets?.load != null,
    )
    var previousLoad by remember(execution.ownerId, execution.id, position) {
        mutableStateOf<LastStrengthLoad?>(null)
    }
    var previousLoadLoading by remember(execution.ownerId, execution.id, position) {
        mutableStateOf(component?.isStrength == true)
    }
    var previousLoadError by remember(execution.ownerId, execution.id, position) {
        mutableStateOf(false)
    }
    var historyAttempt by rememberSaveable(execution.id, position) { mutableIntStateOf(0) }
    LaunchedEffect(execution.ownerId, execution.id, position, component?.name, component?.exerciseId, loadHistoryEnabled, historyAttempt) {
        if (!loadHistoryEnabled || component == null) return@LaunchedEffect
        previousLoadLoading = true
        previousLoadError = false
        try {
            previousLoad = planner.trainingLog.latestStrengthLoad(
                execution.ownerId, component.name, component.exerciseId, execution.scheduledDate, execution.sessionId,
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            previousLoad = null
            previousLoadError = true
        } finally {
            previousLoadLoading = false
        }
    }
    var showLoadHistory by rememberSaveable(execution.id, position) { mutableStateOf(false) }
    var recentLoads by remember(execution.id, position) { mutableStateOf<List<LastStrengthLoad>>(emptyList()) }
    var recentLoadsLoading by remember(execution.id, position) { mutableStateOf(false) }
    var recentLoadsError by remember(execution.id, position) { mutableStateOf(false) }
    LaunchedEffect(execution.ownerId, execution.id, component?.exerciseId, loadHistoryEnabled, showLoadHistory) {
        if (!loadHistoryEnabled || !showLoadHistory || component?.exerciseId == null) return@LaunchedEffect
        recentLoadsLoading = true
        recentLoadsError = false
        try {
            recentLoads = planner.trainingLog.exerciseLoadHistory(
                execution.ownerId, component.exerciseId,
            ).take(8)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            recentLoadsError = true
        } finally {
            recentLoadsLoading = false
        }
    }
    val cues = remember(component) { component?.takeIf { it.explicitTimer }?.let(::WorkoutCues) }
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
    var overview by rememberSaveable(execution.id) { mutableStateOf(false) }
    val view = LocalView.current
    val settings = LocalContext.current.getSharedPreferences(WORKOUT_SETTINGS, android.content.Context.MODE_PRIVATE)
    var keepScreenAwake by remember { mutableStateOf(settings.getBoolean(KEEP_SCREEN_AWAKE, true)) }
    val keepTimerVisible = active && !overview && keepScreenAwake
    DisposableEffect(view, keepTimerVisible) {
        val previous = view.keepScreenOn
        view.keepScreenOn = keepTimerVisible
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
    val manualSection = currentSection ?: history.lastOrNull { it.componentPosition(components) == position }
    val manualCue = if (manualSection != null && cues != null && key != null && savedIds != null) {
        cues.manualCue(manualSection.elapsedAt(execution, now) / 1000, savedIds!!.toSet(), manualSection.id, key)
    } else null
    val enterObservation = {
        if (manualSection != null && manualCue != null && cues != null && key != null && component != null) {
            val seconds = cues.workSeconds(manualCue.seconds)
            manualPrompt = MeasurementPrompt(
                if (cues.slotBased()) cues.eventId(manualSection.id, key, manualCue)
                else java.util.UUID.randomUUID().toString(),
                manualSection.id, manualCue, key, component.name, manualSection.startedAtMs,
                seconds, if (cues.slotBased()) seconds else 0,
            )
        }
    }
    var showFocusMode by rememberSaveable(execution.id, position) { mutableStateOf(false) }
    var showObservationHistory by rememberSaveable(execution.id, position) { mutableStateOf(false) }
    var pendingJump by rememberSaveable(execution.id) { mutableStateOf<Int?>(null) }
    var prompt by remember(execution.id) { mutableStateOf<MeasurementPrompt?>(null) }
    var dismissed by rememberSaveable(execution.id) { mutableStateOf(arrayListOf<String>()) }
    LaunchedEffect(due?.eventId, savedIds, currentSection?.id, active, overview, manualPrompt?.eventId) {
        // Pausing must not discard an in-progress observation. The same Room section
        // stays current until it is stopped or another component is selected.
        if (prompt?.sectionId != currentSection?.id) prompt = null
        val saved = savedIds ?: return@LaunchedEffect
        if (prompt?.eventId?.let(saved::contains) == true) prompt = null
        if (!overview && manualPrompt == null && prompt == null && due != null && due.eventId !in dismissed && due.eventId !in saved) {
            prompt = due
        }
    }

    LaunchedEffect(requestedObservation, opportunities, savedIds) {
        val requested = requestedObservation ?: return@LaunchedEffect
        val saved = savedIds ?: return@LaunchedEffect
        if (requested in saved) {
            onObservationOpened()
        } else {
            val match = opportunities.firstOrNull { it.eventId == requested }
            if (match != null) {
                overview = false
                showObservationHistory = false
                prompt = null
                manualPrompt = match
                onObservationOpened()
            }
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

    if (showObservationHistory && component != null && key != null) {
        WorkoutObservationHistory(
            execution = execution,
            componentKey = key,
            opportunities = opportunities,
            recordedEventIds = savedIds?.toSet(),
            planner = planner,
            busy = busy,
            error = action?.error,
            onRecover = {
                manualPrompt = it
                showObservationHistory = false
            },
            onBack = { showObservationHistory = false },
        )
        return
    }

    val measurement = manualPrompt ?: prompt
    var observationDraftJson by rememberSaveable(execution.id, position, measurement?.eventId) {
        mutableStateOf("{}")
    }
    val observationDraft = remember(observationDraftJson) {
        apiJson.decodeFromString<ObservationDraft>(observationDraftJson)
    }
    val onObservationDraft: (ObservationDraft) -> Unit = {
        observationDraftJson = apiJson.encodeToString(it)
    }
    val observationContext = LocalContext.current
    val dismissMeasurement = {
        measurement?.let {
            dismissed = ArrayList(dismissed + it.eventId)
            val manager = observationContext.getSystemService(android.app.NotificationManager::class.java)
            if (manager.activeNotifications.any { notification ->
                    notification.id == WorkoutTimerService.OBSERVATION_NOTIFICATION &&
                        notification.notification.extras.getString(WORKOUT_OBSERVATION_ID) == it.eventId
                }) manager.cancel(WorkoutTimerService.OBSERVATION_NOTIFICATION)
        }
        prompt = null
        manualPrompt = null
    }
    LaunchedEffect(measurement?.eventId, savedIds) {
        if (measurement != null && savedIds?.contains(measurement.eventId) == true) {
            dismissMeasurement()
        }
    }

    if (measurement != null) {
        BackHandler(enabled = !busy, onBack = dismissMeasurement)
        MeasurementScreen(measurement, busy, action?.error, observationDraft, onObservationDraft, dismissMeasurement) { payload ->
            planner.saveMeasurement(execution, measurement.eventId, payload)
        }
        return
    }

    if (showFocusMode && component?.explicitTimer == true &&
        progress.component(position).status == ComponentStatus.Pending
    ) {
        val captured = opportunities.count { savedIds?.contains(it.eventId) == true }
        val outstanding = opportunities.count { savedIds?.contains(it.eventId) == false }
        TimedComponentFocusScreen(
            component = component,
            result = progress.component(position),
            phases = cues?.phases.orEmpty(),
            sectionMs = sectionMs,
            active = active,
            busy = busy,
            error = action?.error,
            captured = captured,
            outstanding = outstanding,
            onMinimize = { showFocusMode = false },
            onStart = { planner.startComponent(execution, position) },
            onPause = {
                planner.changeExecution(execution.sessionId, execution.id, ExecutionState.paused, execution.scheduledDate)
            },
            onResume = {
                planner.changeExecution(execution.sessionId, execution.id, ExecutionState.active, execution.scheduledDate)
            },
            onStop = { planner.stopComponent(execution, position) },
            onComplete = { planner.completeComponent(execution, position) },
            onHistory = { showObservationHistory = true },
            onEnterObservation = enterObservation,
            canEnterObservation = manualCue != null,
            onSaveBenchmark = { benchmark, done -> planner.saveBenchmark(execution, position, benchmark, done) },
            onSaveActual = { actual, done -> planner.updateComponent(execution, position, actual, done) },
        )
        return
    }

    var menu by rememberSaveable(execution.id) { mutableStateOf(false) }
    var confirmReset by rememberSaveable(execution.id) { mutableStateOf(false) }
    val scroll = key(execution.id, position) { rememberScrollState() }
    val exercises = components.all { it.isStrength }
    val result = progress.component(position)
    val enabled = active && !busy
    val pauseWorkout = {
        planner.changeExecution(execution.sessionId, execution.id, ExecutionState.paused, execution.scheduledDate)
    }
    val restMs = ((progress.restUntilMs ?: 0) - elapsed).coerceAtLeast(0)
    var draft by remember(execution.id, position, result.records) {
        mutableStateOf(component?.takeIf { it.isStrength }?.nextSetDraft(result))
    }
    val eventId = remember(execution.id, position, result.records, draft?.ordinal) {
        java.util.UUID.randomUUID().toString()
    }
    // Immediately latch a set submission until persisted progress confirms it (or fails).
    // This closes the window where repeated taps enqueue duplicate sets in the gym.
    var awaitingSetId by remember(execution.id, position) { mutableStateOf<String?>(null) }
    LaunchedEffect(result.records, action?.error, busy) {
        val pendingId = awaitingSetId
        if (pendingId != null && (result.records.any { it.id == pendingId } || action?.error != null)) {
            awaitingSetId = null
        }
    }
    val remainingComponent = (components.indices.filter { it > position } +
        components.indices.filter { it < position }).firstOrNull {
        progress.component(it).status == ComponentStatus.Pending
    }
    val allComponentsDone = components.isNotEmpty() && components.indices.all {
        progress.component(it).status != ComponentStatus.Pending
    }
    LaunchedEffect(execution.id, allComponentsDone, execution.state, progress.reviewing, busy) {
        if (allComponentsDone && execution.state == ExecutionState.active && !progress.reviewing && !busy) {
            planner.beginReview(execution)
        }
    }
    PaideuoScreen(
        header = {
            PaideuoHeader("Workout", onBack, showTrain = false) {
                Text(formatSeconds(elapsed / 1000), color = PaideuoMint,
                    style = MaterialTheme.typography.titleMedium.copy(fontFeatureSettings = "tnum"))
                Box(Modifier.padding(start = 12.dp)) {
                    FilledTonalIconButton(onClick = { menu = true }, modifier = Modifier.size(48.dp)) {
                        Icon(painterResource(PaideuoIcon.More.drawable), "Session options", Modifier.size(20.dp))
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(text = { Text("Workout overview") }, onClick = {
                            menu = false
                            overview = true
                        })
                        DropdownMenuItem(
                            text = { Text("Keep screen awake") },
                            trailingIcon = { Switch(checked = keepScreenAwake, onCheckedChange = null) },
                            onClick = {
                                keepScreenAwake = !keepScreenAwake
                                settings.edit { putBoolean(KEEP_SCREEN_AWAKE, keepScreenAwake) }
                            },
                        )
                        if (active) {
                            DropdownMenuItem(text = { Text("Pause workout") }, enabled = !busy, onClick = {
                                menu = false
                                pauseWorkout()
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
        },
        scroll = scroll,
        contentSpacing = 18.dp,
        footer = {
            action?.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (progress.autoPausedAtMs != null) {
                Text("Timer paused after six hours. Your recorded workout is saved.")
            }
            val set = draft
            val actual = set?.actual()
            when {
                !active -> WorkoutPrimaryButton("Resume workout", !busy, icon = PaideuoIcon.Play) {
                    planner.changeExecution(execution.sessionId, execution.id, ExecutionState.active, execution.scheduledDate)
                }
                component?.isStrength == true && result.status == ComponentStatus.Complete ->
                    WorkoutPrimaryButton(
                        if (remainingComponent == null) "Review workout" else "Continue to next exercise",
                        !busy, icon = PaideuoIcon.Forward,
                    ) {
                        if (remainingComponent == null) planner.beginReview(execution)
                        else planner.selectComponent(execution, remainingComponent)
                    }
                component?.isStrength == true && result.status != ComponentStatus.Skipped && restMs > 0 ->
                    WorkoutPrimaryButton("End rest", enabled, icon = PaideuoIcon.Forward) { planner.endRest(execution) }
                component?.isStrength == true && result.status != ComponentStatus.Skipped ->
                    WorkoutPrimaryButton(
                        if (awaitingSetId != null || busy) "Saving set…" else
                            if (component.setTarget?.let { result.sets.size.toLong() + 1 >= it } == true)
                                "Log final set · Next" else "Log set ${set?.ordinal?.plus(1) ?: 1}",
                        enabled && actual != null && awaitingSetId == null,
                        icon = PaideuoIcon.Check,
                    ) {
                        if (set != null && actual != null && awaitingSetId == null) {
                            awaitingSetId = eventId
                            planner.recordSet(execution, position, set.ordinal, actual, eventId)
                        }
                    }
                component != null && result.status == ComponentStatus.Pending -> {
                    if (component.explicitTimer && sectionMs == null) {
                        WorkoutPrimaryButton("Start timer", enabled, icon = PaideuoIcon.Play) {
                            planner.startComponent(execution, position)
                        }
                    } else {
                        WorkoutPrimaryButton(if (component.isMobility) "Complete movement" else "Complete component",
                            enabled, icon = PaideuoIcon.Check) {
                            planner.completeComponent(execution, position)
                        }
                    }
                }
            }
        },
    ) {
        if (component != null) {
            key(position) {
                val showsTimer = component.explicitTimer && !component.isStrength && result.status == ComponentStatus.Pending
                val context = if (component.isStrength) "Active workout" else {
                    "Active component · ${prescription.sessionType.value.titleLabel()}"
                }
                if (!component.isStrength) PaideuoPanel(highlighted = true) {
                    PaideuoStatus("Current component · ${position + 1} of ${components.size}")
                    Text(component.name, style = MaterialTheme.typography.headlineLarge)
                    Text(context, color = MaterialTheme.colorScheme.onPrimaryContainer)
                }
                if (!component.isStrength) {
                    val summary = component.summary()
                    val duration = workoutDuration(component.durationMin, component.durationMax)
                    if (summary.isNotBlank() && (!showsTimer || summary != duration)) {
                        Text(summary, color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.bodyLarge)
                    }
                    if (component.isMobility && component.targets?.workSeconds == null) {
                        component.targets?.repetitions?.let { Text("Target · $it rounds") }
                    }
                }
                when {
                    component.isStrength -> draft?.let { current ->
                        StrengthWorkspace(
                            component, result, current, active, busy, restMs, action?.error,
                            workoutTitle = prescription.title,
                            recordedWorkoutSets = progress.components.values.sumOf { it.sets.size },
                            prescribedWorkoutSets = components.sumOf {
                                if (it.isStrength) it.setTarget ?: 0L else 0L
                            },
                            loadHistoryEnabled = loadHistoryEnabled,
                            previousLoad = previousLoad,
                            exerciseId = component.exerciseId,
                            showLoadHistory = showLoadHistory,
                            recentLoads = recentLoads,
                            recentLoadsLoading = recentLoadsLoading,
                            recentLoadsError = recentLoadsError,
                            onToggleLoadHistory = { showLoadHistory = !showLoadHistory },
                            previousLoadLoading = previousLoadLoading,
                            previousLoadError = previousLoadError,
                            onRetryPreviousLoad = { historyAttempt++ },
                            onDraft = {
                                draft = it
                                planner.saveSetDraft(execution, position, it)
                            },
                            onSelect = { ordinal ->
                                val selected = component.nextSetDraft(result, ordinal)
                                draft = selected
                                planner.saveSetDraft(execution, position, selected)
                            },
                            onDelete = { id, done -> planner.deleteSet(execution, position, id, done) },
                            onEdit = { ordinal, set, done -> planner.editSet(execution, position, ordinal, set, done) },
                            onCompleteExercise = {
                                planner.completeComponent(execution, position)
                            },
                        )
                    }
                    result.status == ComponentStatus.Complete ->
                        Text("Completed", style = MaterialTheme.typography.titleMedium)
                    result.status == ComponentStatus.Skipped ->
                        Text("Skipped", style = MaterialTheme.typography.titleMedium)
                    component.explicitTimer -> {
                        WorkoutSecondaryButton("Fullscreen focus mode", enabled = !busy) {
                            showFocusMode = true
                        }
                        TimedControls(component, cues?.phases.orEmpty(), sectionMs) {
                            if (sectionMs != null) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    WorkoutSecondaryButton("Pause workout", enabled = enabled,
                                        modifier = Modifier.weight(1f), icon = PaideuoIcon.Pause, onClick = pauseWorkout)
                                    WorkoutSecondaryButton("Stop timer", enabled = enabled, modifier = Modifier.weight(1f)) {
                                        planner.stopComponent(execution, position)
                                    }
                                }
                            } else {
                                WorkoutSecondaryButton("Complete without timer", enabled = enabled, icon = PaideuoIcon.Check) {
                                    planner.completeComponent(execution, position)
                                }
                            }
                        }
                    }
                }
                if (component.samplingProtocol?.kind?.value == "cycling_benchmark") {
                    var editingBenchmark by rememberSaveable(execution.id, position) { mutableStateOf(false) }
                    val benchmark = result.benchmark
                    PaideuoPanel {
                        Text("Cycling benchmark", style = MaterialTheme.typography.titleLarge)
                        if (benchmark == null) {
                            Text("Record the bike, resistance, target cadence and result for comparable attempts.")
                        } else {
                            Text("${benchmark.bike} · resistance ${benchmark.resistance.targetNumber()} · ${benchmark.targetRpm.targetNumber()} RPM target")
                            benchmark.durationSeconds?.let { Text("Duration · ${formatSeconds(it)}") }
                            benchmark.consoleWatts?.let { Text("Console power · ${it.targetNumber()} W") }
                            benchmark.effort?.let { Text("Benchmark RPE · ${it.targetNumber()}") }
                        }
                        WorkoutSecondaryButton(if (benchmark == null) "Record benchmark" else "Edit benchmark",
                            enabled = !busy) { editingBenchmark = !editingBenchmark }
                    }
                    if (editingBenchmark) {
                        WorkoutBenchmarkEditor(benchmark, sectionMs, busy,
                            onSave = { value ->
                                planner.saveBenchmark(execution, position, value) { editingBenchmark = false }
                            },
                            onCancel = { editingBenchmark = false })
                    }
                }
                if (component.instructions.isNotBlank() && !showsTimer) PaideuoPanel(bordered = false) {
                    Text("Instructions", style = MaterialTheme.typography.titleLarge)
                    Text(component.instructions, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyLarge)
                }
                if (component.explicitTimer && result.status != ComponentStatus.Skipped) {
                    var editActuals by rememberSaveable { mutableStateOf(false) }
                    PaideuoPanel(bordered = false) {
                        Text(if (component.isAerobic) "Workout observation" else "Recorded work",
                            style = MaterialTheme.typography.titleLarge)
                        if (!editActuals) {
                            val actuals = listOfNotNull(
                                result.durationMin?.let { "$it min" },
                                result.rounds?.let { "$it rounds" },
                                result.rpe?.let { "RPE ${it.targetNumber()}" },
                            )
                            if (actuals.isNotEmpty()) Text(actuals.joinToString(" · "))
                            if (result.notes.isNotBlank()) Text(result.notes, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        WorkoutSecondaryButton(
                            if (editActuals) "Close measurements" else "Edit measurements",
                            enabled = !busy,
                        ) { editActuals = !editActuals }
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
                }
                if (cues != null && key != null) {
                    var showOpportunities by rememberSaveable { mutableStateOf(false) }
                    val open = opportunities.filter { savedIds?.contains(it.eventId) == false }
                    val captured = opportunities.count { savedIds?.contains(it.eventId) == true }
                    PaideuoPanel {
                        Text("Observations", style = MaterialTheme.typography.titleMedium)
                        Text("$captured scheduled saved · ${open.size} outstanding", color = PaideuoPale)
                        WorkoutSecondaryButton("Observation history", enabled = !busy) {
                            showObservationHistory = true
                        }
                    }
                    if (open.isNotEmpty()) {
                        WorkoutSecondaryButton(
                            if (showOpportunities) "Hide measurement opportunities" else "Measurement opportunities (${open.size})",
                            enabled = !busy,
                        ) { showOpportunities = !showOpportunities }
                        if (showOpportunities) open.forEach { opportunity ->
                            val label = opportunity.cue.bout?.let { "Interval $it · " }.orEmpty()
                            WorkoutSecondaryButton("$label${formatSeconds(opportunity.elapsedSeconds)}", enabled = !busy) {
                                manualPrompt = opportunity
                            }
                        }
                    }
                    WorkoutSecondaryButton("Enter observation", enabled = !busy && manualCue != null,
                        onClick = enterObservation)
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    WorkoutSecondaryButton("Previous", enabled = !busy && position > 0,
                        modifier = Modifier.weight(1f), icon = PaideuoIcon.Back) {
                        planner.selectComponent(execution, position - 1)
                    }
                    WorkoutSecondaryButton("Next", enabled = !busy && position < components.lastIndex,
                        modifier = Modifier.weight(1f), icon = PaideuoIcon.Forward) {
                        planner.selectComponent(execution, position + 1)
                    }
                }
                PaideuoProgress({
                    components.indices.count { progress.component(it).status != ComponentStatus.Pending }
                        .toFloat() / components.size
                })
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
    draft: ObservationDraft,
    onDraft: (ObservationDraft) -> Unit,
    onSkip: () -> Unit,
    onSave: (JsonObject) -> Unit,
) {
    PaideuoScreen(
        header = { PaideuoHeader("Skip", onSkip, enabled = !busy) },
        contentSpacing = 18.dp,
        footer = {
            val payload = draft.payload(prompt)
            WorkoutPrimaryButton("Save observation", enabled = !busy && payload != null,
                icon = PaideuoIcon.Check) {
                payload?.let(onSave)
            }
        },
    ) {
        val timing = listOfNotNull(
            prompt.cue.bout?.let { "Interval $it" },
            prompt.cue.minute?.let { "Minute $it" },
            formatSeconds(prompt.elapsedSeconds),
        ).joinToString(" · ")
        WorkoutScreenTitle("Log observation", prompt.componentName, timing)
        WorkoutObservationEntry(prompt, busy, error, draft, onDraft, onSave, showSaveButton = false)
    }
}

internal fun formatSeconds(seconds: Long): String =
    if (seconds < 3600) String.format(Locale.getDefault(), "%02d:%02d", seconds / 60, seconds % 60)
    else String.format(Locale.getDefault(), "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
