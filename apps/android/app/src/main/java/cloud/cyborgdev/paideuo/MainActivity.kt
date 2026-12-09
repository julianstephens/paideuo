package cloud.cyborgdev.paideuo

import android.net.Uri
import android.os.Bundle
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.navigation.NavType
import androidx.navigation.navArgument
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.room.Room
import java.time.LocalDate
import kotlinx.coroutines.delay

class MainActivity : ComponentActivity() {
    private val planner by viewModels<PlannerViewModel> {
        viewModelFactory {
            initializer {
                val origin = BuildConfig.BACKEND_ORIGIN
                val api = createPaideuoApi(origin)
                val database = Room.databaseBuilder(
                    applicationContext, ScheduleDatabase::class.java, "schedule.db",
                ).addMigrations(SCHEDULE_MIGRATION_1_2, SCHEDULE_MIGRATION_2_3, SCHEDULE_MIGRATION_3_4, SCHEDULE_MIGRATION_4_5).build()
                PlannerViewModel(
                    origin, api, TokenStore(applicationContext, origin), ScheduleRepository(api, database.workouts()),
                    ExecutionRepository(database, AndroidExecutionClock(applicationContext)),
                )
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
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
    val contentPadding = Modifier.fillMaxSize().safeDrawingPadding().padding(20.dp)
    Column(
        if (session is SessionState.SignedIn) Modifier.fillMaxSize() else contentPadding,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        when (val auth = session) {
            SessionState.Checking -> CircularProgressIndicator()
            SessionState.Unavailable -> {
                PaideuoBrand()
                PaideuoPanel {
                    Text("Could not verify your session.")
                    WorkoutPrimaryButton("Retry", enabled = true, onClick = planner::restore)
                }
            }
            is SessionState.SignedOut -> SignIn(auth, planner::signIn)
            is SessionState.SignedIn -> {
                val unfinished by remember(auth.ownerId) { planner.unfinished(auth.ownerId) }
                    .collectAsStateWithLifecycle(initialValue = null)
                unfinished?.takeIf { it.startedAtMs != null }?.let { stale ->
                    LaunchedEffect(stale.id, stale.startedAtMs, stale.state) {
                        val startedAt = stale.startedAtMs ?: return@LaunchedEffect
                        val remaining = EXECUTION_EXPIRY_MS - (planner.executionTime().wallMs - startedAt)
                        if (remaining > 0) delay(remaining)
                        planner.expireIfStale(stale)
                    }
                }
                val action by planner.executionAction.collectAsStateWithLifecycle()
                val nav = rememberNavController()
                NavHost(nav, startDestination = "schedule") {
                    composable("schedule") {
                        val executions by remember(auth.ownerId, schedule.date) {
                            planner.executionsForDay(auth.ownerId, schedule.date)
                        }.collectAsStateWithLifecycle(initialValue = emptyList())
                        ScheduleScreen(schedule, unfinished, executions, planner::load, planner::signOut) { date, id, resume ->
                            nav.navigate("workout/${Uri.encode(date)}/${Uri.encode(id)}?resume=$resume")
                        }
                    }
                    composable(
                        "workout/{date}/{id}?resume={resume}",
                        arguments = listOf(navArgument("resume") {
                            type = NavType.BoolType
                            defaultValue = false
                        }),
                    ) { entry ->
                        val id = checkNotNull(entry.arguments?.getString("id"))
                        val date = checkNotNull(entry.arguments?.getString("date"))
                        val execution by remember(auth.ownerId, id) { planner.execution(auth.ownerId, id) }
                            .collectAsStateWithLifecycle(initialValue = null)
                        val cached by remember(auth.ownerId, date, id) {
                            planner.cachedWorkout(auth.ownerId, date, id)
                        }.collectAsStateWithLifecycle(initialValue = null)
                        val current = execution
                        val currentAction = action.takeIf { it.sessionId == id }
                        val workout = cached ?: schedule.workouts.find { it.sessionId == id && it.date == date }
                        if (workout?.status == "rest" && (current == null || current.state == ExecutionState.ready)) {
                            Box(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 20.dp, vertical = 8.dp)) {
                                RestDayScreen(
                                    date = LocalDate.parse(workout.date),
                                    restSessions = listOf(workout),
                                    header = { PaideuoHeader() },
                                    onWeekAction = { nav.popBackStack() },
                                    restOnly = schedule.date.toString() == date && schedule.isPrescribedRestDay,
                                )
                            }
                            return@composable
                        }
                        var showExecution by rememberSaveable {
                            mutableStateOf(entry.arguments?.getBoolean("resume") == true)
                        }
                        val closeExecution = { showExecution = false }
                        Box(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 20.dp, vertical = 8.dp)) {
                            if (showExecution && current != null && current.state != ExecutionState.ready) {
                                BackHandler(onBack = closeExecution)
                                WorkoutTimerScreen(current, currentAction, planner, closeExecution)
                            } else {
                                Workout(
                                    workout = workout,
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
}

@Composable
private fun SignIn(state: SessionState.SignedOut, onSignIn: (String, String) -> Unit) {
    var email by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    Column(
        Modifier.imePadding().verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        PaideuoBrand()
        Text("Sign in", style = MaterialTheme.typography.headlineMedium)
        PaideuoPanel {
            OutlinedTextField(
                email, { email = it }, Modifier.fillMaxWidth(),
                label = { Text("Email") }, enabled = !state.busy, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
            )
            OutlinedTextField(
                password, { password = it }, Modifier.fillMaxWidth(),
                label = { Text("Password") }, enabled = !state.busy, singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
            )
            state.message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            WorkoutPrimaryButton(
                if (state.busy) "Signing in…" else "Sign in",
                enabled = email.isNotBlank() && password.isNotEmpty() && !state.busy,
            ) {
                onSignIn(email, password)
                password = ""
            }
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
                PaideuoPanel(highlighted = true) {
                    Text(workout.title, style = MaterialTheme.typography.headlineMedium)
                    val summary = listOfNotNull(workoutDuration(workout.durationMin, workout.durationMax), status)
                    if (summary.isNotEmpty()) Text(summary.joinToString(" · "))
                    if (workout.description.isNotBlank()) Text(workout.description)
                    if (workout.notes.isNotBlank()) Text(workout.notes)
                }
            } else if (loading) {
                CircularProgressIndicator()
            } else {
                Text("Workout unavailable.")
            }
        }
        messages.forEach { Text(it) }
        action?.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (showAction) WorkoutPrimaryButton("Start workout", downloaded && !blocked && !busy, onClick = onStart)
    }
}

internal fun CachedWorkout.prescriptionOrNull() = prescriptionJson?.let {
    runCatching { apiJson.decodeFromString<cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot>(it) }
        .getOrNull()
}
