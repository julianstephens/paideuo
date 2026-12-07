package cloud.cyborgdev.paideuo

import android.app.DatePickerDialog
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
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
                ).build()
                PlannerViewModel(
                    origin, api, TokenStore(applicationContext, origin), ScheduleRepository(api, database.workouts()),
                )
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme {
                Surface(Modifier.fillMaxSize()) { Planner(planner) }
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
                val nav = rememberNavController()
                NavHost(nav, startDestination = "schedule") {
                    composable("schedule") {
                        Schedule(schedule, planner::load, planner::signOut) { id ->
                            nav.navigate("workout/${Uri.encode(id)}")
                        }
                    }
                    composable("workout/{id}") { entry ->
                        Workout(
                            schedule.workouts.find { it.sessionId == entry.arguments?.getString("id") },
                            schedule.loading,
                        ) { nav.popBackStack() }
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
    onDate: (LocalDate) -> Unit,
    onSignOut: () -> Unit,
    onWorkout: (String) -> Unit,
) {
    val context = LocalContext.current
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
        LazyColumn {
            items(state.workouts, key = { it.sessionId }) { workout ->
                Column(
                    Modifier.fillMaxWidth().clickable { onWorkout(workout.sessionId) }.padding(vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(workout.title, style = MaterialTheme.typography.titleMedium)
                    Text(workout.summary())
                }
                HorizontalDivider()
            }
        }
    }
}

@Composable
private fun Workout(workout: CachedWorkout?, loading: Boolean, onBack: () -> Unit) {
    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        TextButton(onClick = onBack) { Text("Back to schedule") }
        if (workout == null) {
            if (loading) CircularProgressIndicator() else Text("Workout unavailable.")
        } else {
            Text(workout.title, style = MaterialTheme.typography.headlineMedium)
            Text(workout.summary())
            if (workout.description.isNotBlank()) Text(workout.description)
            if (workout.notes.isNotBlank()) {
                Text("Notes", style = MaterialTheme.typography.titleMedium)
                Text(workout.notes)
            }
        }
    }
}

private fun CachedWorkout.summary(): String = listOfNotNull(
    date,
    status.replaceFirstChar { it.titlecase() },
    when {
        durationMin != null && durationMax != null && durationMin != durationMax ->
            "$durationMin–$durationMax min"
        durationMin != null -> "$durationMin min"
        durationMax != null -> "Up to $durationMax min"
        else -> null
    },
).joinToString(" · ")
