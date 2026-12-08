package cloud.cyborgdev.paideuo

import android.app.DatePickerDialog
import android.net.Uri
import android.os.Bundle
import androidx.activity.compose.BackHandler
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.room.Room
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

class MainActivity : ComponentActivity() {
    private val planner by viewModels<PlannerViewModel> {
        viewModelFactory {
            initializer {
                val origin = BuildConfig.BACKEND_ORIGIN
                val api = createPaideuoApi(origin)
                val database = Room.databaseBuilder(
                    applicationContext, ScheduleDatabase::class.java, "schedule.db",
                ).addMigrations(SCHEDULE_MIGRATION_1_2, SCHEDULE_MIGRATION_2_3, SCHEDULE_MIGRATION_3_4).build()
                PlannerViewModel(
                    origin, api, TokenStore(applicationContext, origin), ScheduleRepository(api, database.workouts()),
                    ExecutionRepository(database, AndroidExecutionClock(applicationContext)),
                )
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            PaideuoTheme {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { Planner(planner) }
            }
        }
    }
}

@Composable
private fun Planner(planner: PlannerViewModel) {
    val session by planner.session.collectAsStateWithLifecycle()
    val schedule by planner.schedule.collectAsStateWithLifecycle()
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        when (val auth = session) {
            SessionState.Checking -> CircularProgressIndicator()
            SessionState.Unavailable -> {
                Text("Could not verify your session.")
                Button(onClick = planner::restore) { Text("Retry") }
            }
            is SessionState.SignedOut -> SignIn(auth, planner::signIn)
            is SessionState.SignedIn -> {
                val unfinished by remember(auth.ownerId) { planner.unfinished(auth.ownerId) }
                    .collectAsStateWithLifecycle(initialValue = null)
                val action by planner.executionAction.collectAsStateWithLifecycle()
                val nav = rememberNavController()
                NavHost(nav, startDestination = "schedule") {
                    composable("schedule") {
                        val executions by remember(auth.ownerId, schedule.date) {
                            planner.executionsForDay(auth.ownerId, schedule.date)
                        }.collectAsStateWithLifecycle(initialValue = emptyList())
                        Schedule(schedule, unfinished, executions, planner::load, planner::signOut) { date, id ->
                            nav.navigate("workout/${Uri.encode(date)}/${Uri.encode(id)}")
                        }
                    }
                    composable("workout/{date}/{id}") { entry ->
                        val id = checkNotNull(entry.arguments?.getString("id"))
                        val date = checkNotNull(entry.arguments?.getString("date"))
                        val execution by remember(auth.ownerId, id) { planner.execution(auth.ownerId, id) }
                            .collectAsStateWithLifecycle(initialValue = null)
                        val cached by remember(auth.ownerId, date, id) {
                            planner.cachedWorkout(auth.ownerId, date, id)
                        }.collectAsStateWithLifecycle(initialValue = null)
                        val current = execution
                        val currentAction = action.takeIf { it.sessionId == id }
                        var showExecution by rememberSaveable { mutableStateOf(false) }
                        val closeExecution = { showExecution = false }
                        if (showExecution && current != null && current.state != ExecutionState.ready) {
                            BackHandler(onBack = closeExecution)
                            WorkoutTimerScreen(current, currentAction, planner, closeExecution)
                        } else {
                            Workout(
                                workout = cached ?: schedule.workouts.find { it.sessionId == id },
                                execution = current,
                                planner = planner,
                                loading = schedule.loading,
                                action = currentAction,
                                otherOpen = unfinished?.sessionId?.let { it != id } == true,
                                onStart = {
                                    showExecution = true
                                    if (current == null || current.state == ExecutionState.ready) {
                                        planner.changeExecution(id, current?.id, ExecutionState.active, date)
                                    }
                                },
                                onBack = { nav.popBackStack() },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SignIn(state: SessionState.SignedOut, onSignIn: (String, String) -> Unit) {
    var email by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    Column(
        Modifier.imePadding().verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Sign in to Paideuo", style = MaterialTheme.typography.headlineMedium)
        OutlinedTextField(
            email, { email = it }, Modifier.fillMaxWidth(),
            label = { Text("Email") }, enabled = !state.busy, singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
        )
        OutlinedTextField(
            password, { password = it }, Modifier.fillMaxWidth(),
            label = { Text("Password") }, enabled = !state.busy, singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        )
        state.message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        Button(
            shape = MaterialTheme.shapes.small,
            enabled = email.isNotBlank() && password.isNotEmpty() && !state.busy,
            onClick = {
                onSignIn(email, password)
                password = ""
            },
        ) { Text(if (state.busy) "Signing in…" else "Sign in") }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Schedule(
    state: ScheduleState,
    unfinished: WorkoutExecution?,
    executions: List<WorkoutExecution>,
    onDate: (LocalDate) -> Unit,
    onSignOut: () -> Unit,
    onWorkout: (String, String) -> Unit,
) {
    val context = LocalContext.current
    var menu by rememberSaveable { mutableStateOf(false) }
    val refresh = { onDate(state.date) }
    val local = executions.filter { it.scheduledDate == state.date.toString() }.associateBy { it.sessionId }
    val cards = state.workouts.filter { it.sessionId != unfinished?.sessionId }
    val next = cards.firstOrNull {
        it.status == "planned" && it.sessionId !in local && it.prescriptionJson != null && it.revision != null
    }?.sessionId?.takeIf { unfinished == null }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("Schedule", style = MaterialTheme.typography.headlineMedium, modifier = Modifier.weight(1f))
            Box {
                LargeIconButton(R.drawable.ic_more, "Schedule options") { menu = true }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(text = { Text("Refresh") }, enabled = !state.loading, onClick = {
                        menu = false
                        refresh()
                    })
                    DropdownMenuItem(text = { Text("Sign out") }, onClick = {
                        menu = false
                        onSignOut()
                    })
                }
            }
        }
        TextButton(onClick = {
            val date = state.date
            DatePickerDialog(context, { _, year, month, day ->
                onDate(LocalDate.of(year, month + 1, day))
            }, date.year, date.monthValue - 1, date.dayOfMonth).show()
        }) { Text(state.date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL))) }
        PullToRefreshBox(isRefreshing = state.loading, onRefresh = refresh, modifier = Modifier.weight(1f)) {
            LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (unfinished != null) {
                    item {
                        val snapshot = remember(unfinished.prescriptionJson) { unfinished.prescription }
                        WorkoutCard(
                            snapshot.title, snapshot.sessionType.value,
                            workoutDuration(snapshot.plannedDurationMin, snapshot.plannedDurationMax),
                            if (unfinished.state == ExecutionState.paused) "Paused" else "Workout open",
                            listOfNotNull(
                                unfinished.scheduledDate.takeIf { it != state.date.toString() },
                                state.workouts.firstOrNull { it.sessionId == unfinished.sessionId }
                                    ?.takeIf { row -> state.workouts.count { it.title == row.title } > 1 }
                                    ?.let { "Session ${it.position + 1}" },
                            ).joinToString(" · ").ifBlank { null },
                            highlighted = true,
                            onClick = { onWorkout(unfinished.scheduledDate, unfinished.sessionId) },
                        )
                    }
                }
                if (state.error || !state.loading && state.workouts.isEmpty() && local.isEmpty()) {
                    item {
                        val message = when {
                            state.error && state.workouts.isEmpty() -> "Could not load the schedule."
                            state.error -> "Showing saved workouts. Refresh failed."
                            else -> "No workouts scheduled."
                        }
                        Text(message, modifier = Modifier.padding(vertical = 8.dp))
                    }
                }
                items(cards, key = { it.sessionId }) { workout ->
                    val prescription = remember(workout.prescriptionJson) { workout.prescriptionOrNull() }
                    val saved = local[workout.sessionId]
                    val status = when {
                        saved?.state == ExecutionState.finished -> "Saved on this device"
                        saved?.state == ExecutionState.synced -> "Synced"
                        workout.sessionId == next -> "Up next"
                        else -> workout.status.titleLabel()
                    }
                    WorkoutCard(
                        workout.title, prescription?.sessionType?.value,
                        workoutDuration(workout.durationMin, workout.durationMax), status,
                        if (state.workouts.count { it.title == workout.title } > 1) "Session ${workout.position + 1}" else null,
                        workout.sessionId == next,
                        onClick = { onWorkout(workout.date, workout.sessionId) },
                    )
                }
                val localOnly = local.values.filter { attempt ->
                    attempt.sessionId != unfinished?.sessionId && state.workouts.none { it.sessionId == attempt.sessionId }
                }
                items(localOnly, key = { it.sessionId }) { attempt ->
                    val snapshot = remember(attempt.prescriptionJson) { attempt.prescription }
                    WorkoutCard(snapshot.title, snapshot.sessionType.value,
                        workoutDuration(snapshot.plannedDurationMin, snapshot.plannedDurationMax),
                        if (attempt.state == ExecutionState.synced) "Synced" else "Saved on this device",
                        null, false, onClick = { onWorkout(attempt.scheduledDate, attempt.sessionId) })
                }
            }
        }
    }
}

@Composable
private fun WorkoutCard(
    title: String, type: String?, duration: String?, status: String, context: String?,
    highlighted: Boolean, onClick: () -> Unit,
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        onClick = onClick,
        shape = MaterialTheme.shapes.medium,
        color = if (highlighted) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            Text(listOfNotNull(type?.titleLabel(), duration, status, context).joinToString(" · "),
                style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun Workout(
    workout: CachedWorkout?,
    execution: WorkoutExecution?,
    planner: PlannerViewModel,
    loading: Boolean,
    action: ExecutionActionState?,
    otherOpen: Boolean,
    onStart: () -> Unit,
    onBack: () -> Unit,
) {
    val prescription = remember(execution?.prescriptionJson, workout?.prescriptionJson) {
        execution?.prescription ?: workout?.prescriptionOrNull()
    }
    val status = when (execution?.state) {
        ExecutionState.finished -> "Saved on this device · Not synced"
        ExecutionState.synced -> "Synced"
        ExecutionState.paused -> if (execution.progress.reviewing) "Ready for review" else "Paused"
        ExecutionState.active -> "In progress"
        else -> workout?.status?.titleLabel()
    }
    val showAction = execution != null || workout?.status == "planned"
    val downloaded = execution != null || (prescription != null && workout?.revision != null)
    val blocked = otherOpen && (execution == null || execution.state == ExecutionState.ready)
    val messages = if (showAction) listOfNotNull(
        "Refresh the schedule to download this workout.".takeUnless { downloaded },
        "Finish the open workout before starting another.".takeIf { blocked },
    ) else emptyList()
    val busy = action?.busy == true

    if (prescription != null) {
        val canSelect = execution?.canSelectFromOverview() == true
        val needsSection = canSelect && execution?.progress?.selected == null
        val sections = if (execution != null && needsSection) {
            val flow = remember(execution.id) { planner.observedSections(execution.ownerId, execution.id) }
            flow.collectAsStateWithLifecycle(initialValue = null).value
        } else null
        val selectionLoaded = !needsSection || sections != null
        val position = if (selectionLoaded) {
            overviewPosition(execution, prescription.components, sections?.lastOrNull { it.stoppedAtMs == null })
        } else null
        var pendingJump by rememberSaveable(execution?.id) { mutableStateOf<Int?>(null) }
        LaunchedEffect(position, busy, action?.error, pendingJump) {
            if (!busy && pendingJump != null) {
                if (action?.error != null) pendingJump = null
                else if (position == pendingJump) {
                    pendingJump = null
                    onStart()
                }
            }
        }
        WorkoutOverview(
            prescription = prescription,
            execution = execution,
            planner = planner,
            status = status,
            backLabel = "Back to schedule",
            onBack = onBack,
            onOpen = onStart,
            onSelect = execution?.takeIf { canSelect }?.let { current ->
                { index ->
                    if (index == position) onStart()
                    else {
                        pendingJump = index
                        planner.selectComponent(current, index)
                    }
                }
            },
            position = position,
            actionEnabled = downloaded && !blocked && !busy && selectionLoaded && pendingJump == null,
            showAction = showAction,
            messages = messages,
            error = action?.error,
        )
        return
    }

    Column(Modifier.fillMaxSize().imePadding(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        LargeIconButton(R.drawable.ic_arrow_back, "Back to schedule", onClick = onBack)
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (workout != null) {
                Text(workout.title, style = MaterialTheme.typography.headlineMedium)
                val summary = listOfNotNull(workoutDuration(workout.durationMin, workout.durationMax), status)
                if (summary.isNotEmpty()) Text(summary.joinToString(" · "))
                if (workout.description.isNotBlank()) Text(workout.description)
                if (workout.notes.isNotBlank()) Text(workout.notes)
            } else if (loading) {
                CircularProgressIndicator()
            } else {
                Text("Workout unavailable.")
            }
        }
        messages.forEach { Text(it) }
        action?.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (showAction) WorkoutPrimaryButton("Start workout", downloaded && !blocked && !busy, onStart)
    }
}

private fun CachedWorkout.prescriptionOrNull() = prescriptionJson?.let {
    runCatching { apiJson.decodeFromString<cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot>(it) }
        .getOrNull()
}
