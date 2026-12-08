package cloud.cyborgdev.paideuo

import android.app.DatePickerDialog
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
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
import java.util.Locale
import kotlinx.coroutines.delay

class MainActivity : ComponentActivity() {
    private val planner by viewModels<PlannerViewModel> {
        viewModelFactory {
            initializer {
                val origin = BuildConfig.BACKEND_ORIGIN
                val api = createPaideuoApi(origin)
                val database = Room.databaseBuilder(
                    applicationContext, ScheduleDatabase::class.java, "schedule.db",
                ).addMigrations(SCHEDULE_MIGRATION_1_2).build()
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
                        Schedule(schedule, unfinished, planner::load, planner::signOut) { id ->
                            nav.navigate("workout/${Uri.encode(id)}")
                        }
                    }
                    composable("workout/{id}") { entry ->
                        val id = checkNotNull(entry.arguments?.getString("id"))
                        val execution by remember(auth.ownerId, id) { planner.execution(auth.ownerId, id) }
                            .collectAsStateWithLifecycle(initialValue = null)
                        Workout(
                            workout = schedule.workouts.find { it.sessionId == id },
                            execution = execution,
                            loading = schedule.loading,
                            action = action.takeIf { it.sessionId == id },
                            now = planner::executionTime,
                            onChange = { planner.changeExecution(id, execution?.id, it) },
                            onBack = { nav.popBackStack() },
                        )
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

@Composable
private fun Schedule(
    state: ScheduleState,
    unfinished: WorkoutExecution?,
    onDate: (LocalDate) -> Unit,
    onSignOut: () -> Unit,
    onWorkout: (String) -> Unit,
) {
    val context = LocalContext.current
    LazyColumn {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("Schedule", style = MaterialTheme.typography.headlineMedium)
                    TextButton(onClick = onSignOut) { Text("Sign out") }
                }
                TextButton(onClick = {
                    val date = state.date
                    DatePickerDialog(context, { _, year, month, day ->
                        onDate(LocalDate.of(year, month + 1, day))
                    }, date.year, date.monthValue - 1, date.dayOfMonth).show()
                }) { Text(state.date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL))) }
                if (unfinished != null) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = MaterialTheme.shapes.small,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(unfinished.prescription.title, style = MaterialTheme.typography.titleMedium)
                            Button(
                                onClick = { onWorkout(unfinished.sessionId) },
                                shape = MaterialTheme.shapes.small,
                            ) { Text("Open workout") }
                        }
                    }
                }
                if (state.loading) {
                    CircularProgressIndicator()
                } else if (state.error) {
                    Text(if (state.workouts.isEmpty()) "Could not load workouts." else "Showing saved workouts. Refresh failed.")
                } else if (state.workouts.isEmpty()) {
                    Text("No workouts scheduled.")
                }
                if (!state.loading) {
                    TextButton(onClick = { onDate(state.date) }) { Text(if (state.error) "Retry" else "Refresh") }
                }
            }
        }
        items(state.workouts, key = { it.sessionId }) { workout ->
            Surface(color = MaterialTheme.colorScheme.surface) {
                Column(
                    Modifier.fillMaxWidth().clickable { onWorkout(workout.sessionId) }.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(workout.title, style = MaterialTheme.typography.titleMedium)
                    Text(workout.summary(), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }
    }
}

@Composable
private fun Workout(
    workout: CachedWorkout?,
    execution: WorkoutExecution?,
    loading: Boolean,
    action: ExecutionActionState?,
    now: () -> ExecutionTime,
    onChange: (ExecutionState) -> Unit,
    onBack: () -> Unit,
) {
    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        TextButton(onClick = onBack) { Text("Back to schedule") }
        val prescription = remember(execution?.prescriptionJson) { execution?.prescription }
        val title = prescription?.title ?: workout?.title
        if (title == null) {
            if (loading) CircularProgressIndicator() else Text("Workout unavailable.")
            return@Column
        }
        Text(title, style = MaterialTheme.typography.headlineMedium)
        val summary = if (prescription != null && execution != null) {
            workoutSummary(
                execution.scheduledDate, workout?.status, prescription.plannedDurationMin,
                prescription.plannedDurationMax,
            )
        } else {
            workout?.summary()
        }
        if (summary != null) Text(summary, color = MaterialTheme.colorScheme.onSurfaceVariant)
        val description = prescription?.description ?: workout?.description.orEmpty()
        val notes = prescription?.notes ?: workout?.notes.orEmpty()
        if (description.isNotBlank()) Text(description)
        if (notes.isNotBlank()) {
            Text("Notes", style = MaterialTheme.typography.titleMedium)
            Text(notes)
        }
        if (execution != null || workout?.status == "planned") {
            ExecutionPanel(execution, workout, action, now, onChange)
        }
    }
}

@Composable
private fun ExecutionPanel(
    execution: WorkoutExecution?,
    workout: CachedWorkout?,
    action: ExecutionActionState?,
    now: () -> ExecutionTime,
    onChange: (ExecutionState) -> Unit,
) {
    val busy = action?.busy == true
    val state = execution?.state ?: ExecutionState.ready
    var elapsed by remember(execution) { mutableLongStateOf(execution?.elapsedAt(now()) ?: 0L) }
    LaunchedEffect(execution) {
        if (execution?.state == ExecutionState.active) {
            while (true) {
                elapsed = execution.elapsedAt(now())
                delay(250)
            }
        }
    }
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.small,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                when (state) {
                    ExecutionState.ready -> "Ready to start"
                    ExecutionState.active -> "Workout in progress"
                    ExecutionState.paused -> "Workout paused"
                    ExecutionState.finished -> "Workout finished · Saved on this device"
                    ExecutionState.synced -> "Workout synced"
                },
                style = MaterialTheme.typography.titleMedium,
            )
            if (execution != null) {
                Text(
                    formatElapsed(elapsed),
                    style = MaterialTheme.typography.headlineSmall.merge(TextStyle(fontFeatureSettings = "tnum")),
                )
            }
            if (state == ExecutionState.ready || state == ExecutionState.paused) {
                val available = execution != null || (workout?.prescriptionJson != null && workout.revision != null)
                Button(
                    onClick = { onChange(ExecutionState.active) },
                    enabled = available && !busy,
                    shape = MaterialTheme.shapes.small,
                ) { Text(if (state == ExecutionState.paused) "Resume workout" else "Start workout") }
                if (!available) Text("Refresh the schedule to download this workout.")
            }
            if (state == ExecutionState.active) {
                OutlinedButton(
                    onClick = { onChange(ExecutionState.paused) },
                    enabled = !busy,
                    shape = MaterialTheme.shapes.small,
                ) { Text("Pause workout") }
            }
            if (state == ExecutionState.active || state == ExecutionState.paused) {
                OutlinedButton(
                    onClick = { onChange(ExecutionState.finished) },
                    enabled = !busy,
                    shape = MaterialTheme.shapes.small,
                ) { Text("Finish workout") }
            }
            action?.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }
}

private fun formatElapsed(ms: Long): String {
    val seconds = ms / 1000
    return String.format(Locale.getDefault(), "%02d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
}

private fun CachedWorkout.summary(): String = workoutSummary(date, status, durationMin, durationMax)

private fun workoutSummary(date: String, status: String?, durationMin: Long?, durationMax: Long?) = listOfNotNull(
    date,
    status?.replaceFirstChar { it.titlecase() },
    when {
        durationMin != null && durationMax != null && durationMin != durationMax ->
            "$durationMin–$durationMax min"
        durationMin != null -> "$durationMin min"
        durationMax != null -> "Up to $durationMax min"
        else -> null
    },
).joinToString(" · ")
