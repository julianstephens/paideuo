package cloud.cyborgdev.paideuo

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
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
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.navigation.NavType
import androidx.navigation.navArgument
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import java.time.LocalDate
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.first

class MainActivity : ComponentActivity() {
    private var notificationWorkout by mutableStateOf<String?>(null)
    private var notificationObservation by mutableStateOf<String?>(null)
    private var notificationCheckIn by mutableStateOf(false)

    private val planner by viewModels<PlannerViewModel> {
        viewModelFactory {
            initializer {
                val origin = BuildConfig.BACKEND_ORIGIN
                val api = createPaideuoApi(origin)
                val app = application as PaideuoApplication
                PlannerViewModel(
                    origin, api, TokenStore(app, origin), ScheduleRepository(
                        api,
                        app.database.workouts(),
                        V2DownloadAuthorityRepository(app.database, api, V2InstallationIdentity(app)),
                    ),
                    app.executions, app::setWorkoutAccount, createSavedStateHandle(), NutritionRepository(api, app.database),
                    LogWriteJournal(app.database.logWrites(), origin),
                    publishedDatabase = app.database,
                    isOffline = {
                        val connectivity = app.getSystemService(ConnectivityManager::class.java)
                        val network = connectivity.activeNetwork
                        network == null || connectivity.getNetworkCapabilities(network)
                            ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) != true
                    },
                )
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        notificationWorkout = if (savedInstanceState == null) workoutFrom(intent)
            else savedInstanceState.getString(WORKOUT_EXECUTION_ID)
        notificationObservation = if (savedInstanceState == null) intent.getStringExtra(WORKOUT_OBSERVATION_ID)
            else savedInstanceState.getString(WORKOUT_OBSERVATION_ID)
        notificationCheckIn = if (savedInstanceState == null) intent.action == OPEN_DAILY_CHECK_IN
            else savedInstanceState.getBoolean(OPEN_DAILY_CHECK_IN, false)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
        setContent {
            PaideuoTheme {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    Planner(planner, notificationWorkout, notificationObservation, notificationCheckIn,
                        onNotificationOpened = {
                            notificationWorkout = null
                            notificationObservation = null
                            notificationCheckIn = false
                        })
                }
            }
        }
    }

    private val reconnect = object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
            notifyConnectivityChanged()
        }

        override fun onLost(network: Network) {
            notifyConnectivityChanged()
        }

        private fun notifyConnectivityChanged() {
            runOnUiThread {
                if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) planner.onConnectivityChanged()
            }
        }
    }

    override fun onStart() {
        super.onStart()
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(reconnect)
        planner.onConnectivityChanged()
    }

    override fun onStop() {
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(reconnect)
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        notificationWorkout = workoutFrom(intent)
        notificationObservation = intent.getStringExtra(WORKOUT_OBSERVATION_ID)
        notificationCheckIn = intent.action == OPEN_DAILY_CHECK_IN
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(WORKOUT_EXECUTION_ID, notificationWorkout)
        outState.putString(WORKOUT_OBSERVATION_ID, notificationObservation)
        outState.putBoolean(OPEN_DAILY_CHECK_IN, notificationCheckIn)
    }

    private fun workoutFrom(intent: Intent): String? = intent.data?.schemeSpecificPart
        ?.takeIf { intent.action == OPEN_WORKOUT_TIMER && intent.data?.scheme == "paideuo-workout" }
}

@Composable
private fun Planner(
    planner: PlannerViewModel, notificationWorkout: String?, notificationObservation: String?,
    notificationCheckIn: Boolean, onNotificationOpened: () -> Unit,
) {
    val session by planner.session.collectAsStateWithLifecycle()
    val reminderContext = LocalContext.current
    LaunchedEffect(session) {
        if (session is SessionState.SignedOut) CheckInReminders.deactivate(reminderContext)
    }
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
            is SessionState.SignedIn -> key(auth.navigationId) {
                Train(planner, auth.ownerId, notificationWorkout, notificationObservation, notificationCheckIn, onNotificationOpened)
            }
        }
    }
}

@Composable
private fun Train(
    planner: PlannerViewModel,
    ownerId: String,
    notificationWorkout: String?,
    notificationObservation: String?,
    notificationCheckIn: Boolean,
    onNotificationOpened: () -> Unit,
) {
    val unfinishedFlow = remember(ownerId) { planner.unfinished(ownerId) }
    val unfinished by unfinishedFlow.collectAsStateWithLifecycle(initialValue = null)
    unfinished?.takeIf { it.state == ExecutionState.active }?.let { active ->
        LaunchedEffect(active.id, active.activeWallMs, active.activeMonotonicMs) {
            val remaining = active.remainingActiveMs(planner.executionTime())
            if (remaining > 0) delay(remaining)
            planner.expireIfStale(active)
        }
    }
    TrackActiveWorkout(planner, ownerId)
    val schedule by planner.schedule.collectAsStateWithLifecycle()
    val action by planner.executionAction.collectAsStateWithLifecycle()
    val nav = rememberNavController()
    val logDrafts = rememberSaveableStateHolder()
    val currentEntry by nav.currentBackStackEntryAsState()
    val route = currentEntry?.destination?.route
    val selectedTab = TrainTab.entries.firstOrNull { it.route == route } ?: TrainTab.Today
    val reminderContext = LocalContext.current
    LaunchedEffect(ownerId) { CheckInReminders.activate(reminderContext, ownerId) }
    LaunchedEffect(ownerId, notificationCheckIn) {
        if (notificationCheckIn) {
            planner.load(LocalDate.now())
            nav.selectTrainTab(TrainTab.CheckIn)
            onNotificationOpened()
        }
    }

    LaunchedEffect(ownerId, notificationWorkout, notificationObservation) {
        val requested = notificationWorkout ?: return@LaunchedEffect
        val workout = unfinishedFlow.first()
        if (workout?.id == requested && workout.state in listOf(ExecutionState.active, ExecutionState.paused)) {
            nav.openTrainWorkout(workout.scheduledDate, workout.sessionId, resume = true)
            nav.currentBackStackEntry?.savedStateHandle?.set(WORKOUT_OBSERVATION_ID, notificationObservation)
        }
        onNotificationOpened()
    }

    Scaffold(
        modifier = Modifier.fillMaxSize(),
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        bottomBar = {
            if (showsTrainNavigation(route)) TrainNavigationBar(selectedTab, nav::selectTrainTab)
        },
    ) { padding ->
        NavHost(
            navController = nav,
            startDestination = TrainTab.Today.route,
            modifier = Modifier.padding(padding).consumeWindowInsets(padding),
        ) {
            composable(TrainTab.Today.route) {
                val executions by remember(ownerId, schedule.date) {
                    planner.executionsForDay(ownerId, schedule.date)
                }.collectAsStateWithLifecycle(initialValue = emptyList())
                TodayScreen(
                    state = schedule,
                    unfinished = unfinished,
                    executions = executions,
                    onDate = planner::load,
                    onSignOut = {
                        CheckInReminders.deactivate(reminderContext)
                        planner.signOut()
                    },
                    onSettings = { nav.navigate(SETTINGS_ROUTE) },
                    onWorkout = nav::openTrainWorkout,
                    onMenu = nav::openTrainingMenu,
                    onRecovery = { date, id -> nav.navigate("recovery/${Uri.encode(date)}/${Uri.encode(id)}") },
                    onTab = nav::selectTrainTab,
                    onLogMeal = { nav.openMealForm(schedule.date, MealFormAction.Add, MealKind.Logged) },
                    onViewAllUpcoming = nav::openUpcoming,
                )
            }
            composable(UPCOMING_ROUTE) { entry ->
                val date = checkNotNull(entry.arguments?.getString("date"))
                val selected = LocalDate.parse(date)
                LaunchedEffect(date) { if (schedule.date != selected) planner.load(selected) }
                val state = schedule.takeIf { it.date == selected } ?: ScheduleState(date = selected, loading = true)
                val planned = state.laterScheduleEntries()
                val openEntry: (ScheduleEntry) -> Unit = { session ->
                    if (session.status == "Rest") {
                        nav.navigate("recovery/${Uri.encode(session.date)}/${Uri.encode(session.id)}")
                    } else if (session.id.startsWith("v2-runtime:")) {
                        nav.openTrainingMenu(session.date)
                    } else {
                        nav.openTrainWorkout(session.date, session.id, false)
                    }
                }
                UpcomingScheduleScreen(
                    entries = planned,
                    selectedDate = selected,
                    onBack = { nav.popBackStack() },
                    onEntry = openEntry,
                )
            }
            composable(TRAINING_MENU_ROUTE) { entry ->
                val date = checkNotNull(entry.arguments?.getString("date"))
                val selected = LocalDate.parse(date)
                LaunchedEffect(date) { if (schedule.date != selected) planner.load(selected) }
                val executions by remember(ownerId, selected) {
                    planner.executionsForDay(ownerId, selected)
                }.collectAsStateWithLifecycle(initialValue = emptyList())
                val state = schedule.takeIf { it.date == selected } ?: ScheduleState(date = selected, loading = true)
                val plan = remember(state, unfinished, executions) { state.dayTrainingPlan(unfinished, executions) }
                val running = unfinished?.takeIf { it.scheduledDate == date }
                var elapsed by remember(running?.id, running?.state) { mutableStateOf(running?.elapsedMs) }
                LaunchedEffect(running?.id, running?.state, running?.elapsedMs, running?.activeWallMs) {
                    val active = running ?: return@LaunchedEffect
                    do {
                        elapsed = active.elapsedAt(planner.executionTime())
                        if (active.state != ExecutionState.active) break
                        delay(1000)
                    } while (true)
                }
                DayTrainingMenuScreen(
                    date = selected, plan = plan, offline = state.offline, loading = state.loading,
                    action = action, otherOpenId = unfinished?.sessionId,
                    onBack = { nav.popBackStack() },
                    onDetail = { session ->
                        if (!session.planned && !session.running && session.execution == null)
                            nav.openTrainWorkout(date, session.entry.id, false)
                        else nav.openSessionDetail(date, session.entry.id)
                    },
                    onStart = { session ->
                        if (session.running || (!state.loading && session.canStart(state.offline) && unfinished == null)) {
                            if (!session.running) planner.changeExecution(session.entry.id, session.execution?.id, ExecutionState.active, date)
                            nav.openTrainWorkout(date, session.entry.id, true)
                        }
                    },
                    onSync = planner::syncWorkout,
                    onReviewDay = { nav.openDayPrescriptions(date) },
                    onRefresh = { planner.load(selected) },
                    activeElapsedMs = elapsed,
                    onRecovery = if (state.recoveryDay.assignments.isNotEmpty() || state.recoveryDay.entries.isNotEmpty()) {
                        { nav.navigate("recovery/${Uri.encode(date)}/${Uri.encode(NATIVE_REST_MENU)}") }
                    } else null,
                )
            }
            composable(DAY_PRESCRIPTIONS_ROUTE) { entry ->
                val date = LocalDate.parse(checkNotNull(entry.arguments?.getString("date")))
                LaunchedEffect(date) { if (schedule.date != date) planner.load(date) }
                val executions by remember(ownerId, date) {
                    planner.executionsForDay(ownerId, date)
                }.collectAsStateWithLifecycle(initialValue = emptyList())
                val state = schedule.takeIf { it.date == date } ?: ScheduleState(date = date, loading = true)
                val plan = remember(state, unfinished, executions) { state.dayTrainingPlan(unfinished, executions) }
                DayPrescriptionsScreen(date, plan) { nav.popBackStack() }
            }
            composable(SESSION_DETAIL_ROUTE) { entry ->
                val id = checkNotNull(entry.arguments?.getString("id"))
                val date = checkNotNull(entry.arguments?.getString("date"))
                val selected = LocalDate.parse(date)
                LaunchedEffect(date) { if (schedule.date != selected) planner.load(selected) }
                val execution by remember(ownerId, id) { planner.execution(ownerId, id) }
                    .collectAsStateWithLifecycle(initialValue = null)
                val cached by remember(ownerId, date, id) { planner.cachedWorkout(ownerId, date, id) }
                    .collectAsStateWithLifecycle(initialValue = null)
                val workout = cached ?: schedule.workouts.find { it.sessionId == id && it.date == date }
                val current = execution?.takeIf { it.scheduledDate == date }
                var elapsed by remember(current?.id, current?.state) { mutableStateOf(current?.elapsedMs) }
                LaunchedEffect(current?.id, current?.state, current?.elapsedMs, current?.activeWallMs) {
                    val running = current ?: return@LaunchedEffect
                    do {
                        elapsed = running.elapsedAt(planner.executionTime())
                        if (running.state != ExecutionState.active) break
                        delay(1000)
                    } while (true)
                }
                SessionDetailScreen(
                    date = selected,
                    workout = workout,
                    execution = current,
                    context = schedule.nativeContext?.takeIf { it.date == date }?.workouts?.find { it.sessionId == id },
                    offline = schedule.offline,
                    busy = action.busy || schedule.loading,
                    error = action.error.takeIf { action.sessionId == id },
                    otherOpen = unfinished?.sessionId?.let { it != id } == true,
                    onBack = { nav.popBackStack() },
                    onStart = {
                        if (current?.state in listOf(ExecutionState.active, ExecutionState.paused) ||
                            (!schedule.loading && workout?.status == "planned" && (workout.canStartFromCache() || (!schedule.offline && workout.canStartOnline())) && unfinished == null)) {
                            if (current == null || current.state == ExecutionState.ready) {
                                planner.changeExecution(id, current?.id, ExecutionState.active, date)
                            }
                            nav.openTrainWorkout(date, id, true)
                        }
                    },
                    onReview = { nav.openTrainWorkout(date, id, current?.state in listOf(ExecutionState.finished, ExecutionState.synced)) },
                    onSync = { current?.let(planner::syncWorkout) },
                    onRefresh = { planner.load(selected) },
                    onReleaseDownload = { workout?.let(planner::releaseV2Download) },
                    elapsedMs = elapsed,
                )
            }
            composable(SETTINGS_ROUTE) {
                Box(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 20.dp)) {
                    PaideuoSettingsScreen(ownerId, onPublishedPlans = { nav.navigate("v2-published-plans") }) { nav.popBackStack() }
                }
            }
            composable("v2-published-plans") {
                Box(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 20.dp)) {
                    V2PublishedPlansScreen(ownerId,
                        loadIndex = { planner.publishedPrograms(ownerId) },
                        loadPlan = { planner.publishedPlan(ownerId, it) },
                        onBack = { nav.popBackStack() },
                        startWorkout = { programId, executionId ->
                            val workout = planner.startV2(ownerId, programId, executionId)
                            nav.openTrainWorkout(workout.scheduledDate, workout.sessionId, resume = true)
                        },
                    )
                }
            }
            composable(TrainTab.Meals.route) {
                MealsScreen(
                    controller = planner.meals,
                    ownerId = ownerId,
                    onAdd = { date, kind, meal -> nav.openMealForm(date, MealFormAction.Add, kind, meal = meal) },
                    onEntry = { meal, eat ->
                        nav.openMealForm(LocalDate.parse(meal.date), if (eat) MealFormAction.Eat else MealFormAction.Edit,
                            meal.kind, meal.id)
                    },
                    onReview = { write ->
                        val kind = MealKind.entries.first { it.path == write.kind }
                        nav.openMealForm(LocalDate.parse(write.date), MealFormAction.Review, kind, write.operationId)
                    },
                )
            }
            composable(
                MEAL_FORM_ROUTE,
                arguments = listOf(navArgument("id") { type = NavType.StringType; nullable = true; defaultValue = null }),
            ) { entry ->
                val args = checkNotNull(entry.arguments)
                val date = LocalDate.parse(checkNotNull(args.getString("date")))
                val formAction = MealFormAction.valueOf(checkNotNull(args.getString("action")))
                val kind = MealKind.valueOf(checkNotNull(args.getString("kind")))
                val context = LocalContext.current
                val saved by entry.savedStateHandle.getStateFlow<String?>("meal-save-notice", null).collectAsStateWithLifecycle()
                LaunchedEffect(saved) {
                    saved?.let {
                        if (nav.currentBackStackEntry == entry) {
                            Toast.makeText(context, it, Toast.LENGTH_SHORT).show()
                            nav.popBackStack()
                        }
                    }
                }
                val from = nav.previousBackStackEntry?.destination?.route
                MealFormScreen(
                    planner.meals, date, formAction, kind, args.getString("id"),
                    onBack = { nav.popBackStack() },
                    onSaved = { entry.savedStateHandle["meal-save-notice"] = it },
                    backLabel = if (from == TrainTab.Today.route || from == RECOVERY_ROUTE) "Schedule" else "Meals",
                    initialMeal = entry.savedStateHandle[MEAL_FORM_INITIAL_MEAL],
                )
            }
            composable(TrainTab.CheckIn.route) {
                logDrafts.SaveableStateProvider("check-in:${schedule.date}") {
                    Box(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 20.dp)) {
                        CheckInScreen(planner.trainingLog, ownerId, schedule.date)
                    }
                }
            }
            composable(TrainTab.Measure.route) {
                logDrafts.SaveableStateProvider("measure:${schedule.date}") {
                    Box(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 20.dp)) {
                        PerformanceScreen(planner.trainingLog, ownerId, schedule.date) {
                            nav.selectTrainTab(TrainTab.Today)
                        }
                    }
                }
            }
            composable(RECOVERY_ROUTE) { entry ->
                val id = checkNotNull(entry.arguments?.getString("id"))
                val date = checkNotNull(entry.arguments?.getString("date"))
                LaunchedEffect(date) { if (schedule.date.toString() != date) planner.load(LocalDate.parse(date)) }
                val recoveryAction by planner.recoveryAction.collectAsStateWithLifecycle()
                val recovery = schedule.recoveryDay.takeIf { schedule.date.toString() == date } ?: RecoveryDayState()
                val hasEvidence = recovery.entries.isNotEmpty() || recovery.assignments.isNotEmpty()
                val cached by remember(ownerId, date, id) { planner.cachedWorkout(ownerId, date, id) }
                    .collectAsStateWithLifecycle(initialValue = null)
                val workout = cached ?: schedule.workouts.find { it.sessionId == id && it.date == date }
                Box(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 20.dp, vertical = 8.dp)) {
                    if (workout?.status == "rest" || (id == NATIVE_REST_MENU && schedule.date.toString() == date && (schedule.nativeRest != null || hasEvidence))) {
                        RestDayScreen(
                            date = LocalDate.parse(date),
                            restSessions = if (schedule.date.toString() == date && schedule.isPrescribedRestDay) schedule.workouts else listOfNotNull(workout),
                            header = { PaideuoHeader() },
                            onBack = { nav.popBackStack() },
                            next = schedule.upcoming.firstOrNull { it.status == "Planned" },
                            nativeRest = schedule.nativeRest.takeIf { schedule.date.toString() == date },
                            protectedRest = schedule.date.toString() == date && schedule.isPrescribedRestDay,
                            hasRecoveryEvidence = hasEvidence,
                            recoveryContent = {
                                val loading = schedule.date.toString() == date && (schedule.loading || schedule.recoveryLoading)
                                RecoveryEvidenceSection(recovery, loading, schedule.offline, recoveryAction,
                                    planner::recoveryNow, planner::editRecovery, planner::saveRecovery, planner::discardRecovery,
                                    { planner.load(LocalDate.parse(date)) })
                                if (!loading && !hasEvidence && schedule.nativeRest?.recovery?.state == "assigned")
                                    Text("Recovery prescription unavailable. Refresh the schedule.")
                            },
                            onTab = nav::selectTrainTab,
                        )
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            PaideuoHeader("Back to schedule", { nav.popBackStack() })
                            if ((schedule.loading || schedule.recoveryLoading) && schedule.date.toString() == date) {
                                CircularProgressIndicator()
                            } else {
                                Text("Recovery entry unavailable. Refresh the schedule or return to Schedule.")
                                WorkoutSecondaryButton("Refresh schedule") { planner.load(LocalDate.parse(date)) }
                            }
                        }
                    }
                }
            }
            composable(
                WORKOUT_ROUTE,
                arguments = listOf(navArgument("resume") {
                    type = NavType.BoolType
                    defaultValue = false
                }),
            ) { entry ->
                val id = checkNotNull(entry.arguments?.getString("id"))
                val date = checkNotNull(entry.arguments?.getString("date"))
                val execution by remember(ownerId, id) { planner.execution(ownerId, id) }
                    .collectAsStateWithLifecycle(initialValue = null)
                val cached by remember(ownerId, date, id) { planner.cachedWorkout(ownerId, date, id) }
                    .collectAsStateWithLifecycle(initialValue = null)
                val current = execution
                val currentAction = action.takeIf { it.sessionId == id }
                // A native workout saved in this visit returns to the Today sync
                // review (pinned action + navigation). Opening an existing result
                // remains a detailed read-only review.
                var performedNative by rememberSaveable(id) { mutableStateOf(false) }
                LaunchedEffect(current?.state, currentAction?.busy) {
                    if (current?.isV2Runtime != true) return@LaunchedEffect
                    if (current.state == ExecutionState.active || current.state == ExecutionState.paused) {
                        performedNative = true
                    } else if (performedNative && current.state in listOf(ExecutionState.finished, ExecutionState.synced)
                        && currentAction?.busy != true) {
                        performedNative = false
                        if (schedule.date.toString() != date) planner.load(LocalDate.parse(date))
                        val returned = nav.popBackStack(TRAINING_MENU_ROUTE, false)
                        if (!returned || nav.currentBackStackEntry?.arguments?.getString("date") != date) {
                            nav.popBackStack(TrainTab.Today.route, false)
                            nav.openTrainingMenu(date)
                        }
                    }
                }
                val workout = cached ?: schedule.workouts.find { it.sessionId == id && it.date == date }
                val enteredInExecution = entry.arguments?.getBoolean("resume") == true
                val showExecution by entry.savedStateHandle.getStateFlow(SHOW_WORKOUT_EXECUTION, enteredInExecution)
                    .collectAsStateWithLifecycle()
                val closeExecution: () -> Unit = {
                    if (enteredInExecution) nav.popBackStack()
                    else entry.savedStateHandle[SHOW_WORKOUT_EXECUTION] = false
                }
                var showHeartImport by rememberSaveable(ownerId, id) { mutableStateOf(false) }
                var showHeartSync by rememberSaveable(ownerId, id) { mutableStateOf(false) }
                var showHeartAnalysis by rememberSaveable(ownerId, id) { mutableStateOf(false) }
                BackHandler(enabled = showHeartImport || showHeartSync || showHeartAnalysis) {
                    when {
                        showHeartImport -> showHeartImport = false
                        showHeartAnalysis -> showHeartAnalysis = false
                        else -> showHeartSync = false
                    }
                }
                Box(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 20.dp, vertical = 8.dp)) {
                    if (showHeartImport) {
                        HealthConnectImportScreen(planner.trainingLog, ownerId, id) { showHeartImport = false }
                    } else if (showHeartAnalysis) {
                        HeartRateAnalysisScreen(planner.trainingLog, ownerId, id,
                            onBack = { showHeartAnalysis = false },
                            onSync = { if (id.startsWith("v2-runtime:")) showHeartImport = true else showHeartSync = true; showHeartAnalysis = false })
                    } else if (showHeartSync) {
                        HeartRateSyncScreen(planner.trainingLog, ownerId, id,
                            onBack = { showHeartSync = false },
                            onHealthConnect = { showHeartImport = true })
                    } else if (showExecution && current != null && current.state != ExecutionState.ready) {
                        BackHandler(onBack = closeExecution)
                        val requestedObservation by entry.savedStateHandle.getStateFlow<String?>(WORKOUT_OBSERVATION_ID, null).collectAsStateWithLifecycle()
                        WorkoutTimerScreen(current, currentAction, planner, closeExecution,
                            requestedObservation = requestedObservation,
                            onObservationOpened = { entry.savedStateHandle[WORKOUT_OBSERVATION_ID] = null })
                    } else {
                        Workout(
                            workout = workout,
                            execution = current,
                            planner = planner,
                            loading = schedule.loading,
                            offline = schedule.offline,
                            action = currentAction,
                            otherOpen = unfinished?.sessionId?.let { it != id } == true,
                            onStart = {
                                if (schedule.loading && (current == null || current.state == ExecutionState.ready)) return@Workout
                                entry.savedStateHandle[SHOW_WORKOUT_EXECUTION] = true
                                if (current == null || current.state == ExecutionState.ready) {
                                    planner.changeExecution(id, current?.id, ExecutionState.active, date)
                                }
                            },
                            onBack = { nav.popBackStack() },
                            onRetry = { planner.load(LocalDate.parse(date)) },
                            onImportHeartRate = { showHeartImport = true },
                            onHeartRateSync = { showHeartSync = true },
                            onHeartRateAnalysis = { showHeartAnalysis = true },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TrackActiveWorkout(planner: PlannerViewModel, ownerId: String) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val requestPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    LaunchedEffect(ownerId, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            planner.unfinished(ownerId)
                .distinctUntilChangedBy { Triple(it?.id, it?.state, it?.activeMonotonicMs) }
                .collect { execution ->
                    if (execution?.state != ExecutionState.active) return@collect
                    if (execution.isExpired(planner.executionTime())) {
                        planner.expireIfStale(execution)
                        return@collect
                    }
                    try {
                        WorkoutTimerService.start(context, execution)
                    } catch (_: IllegalStateException) {
                        Toast.makeText(context, "Background workout controls are unavailable.", Toast.LENGTH_SHORT).show()
                    } catch (_: SecurityException) {
                        Toast.makeText(context, "Background workout controls are unavailable.", Toast.LENGTH_SHORT).show()
                    }
                    if (Build.VERSION.SDK_INT >= 33 &&
                        context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                    ) {
                        val settings = context.getSharedPreferences(WORKOUT_SETTINGS, Context.MODE_PRIVATE)
                        if (!settings.getBoolean("notification-requested", false)) {
                            settings.edit { putBoolean("notification-requested", true) }
                            requestPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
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
    offline: Boolean,
    action: ExecutionActionState?,
    otherOpen: Boolean,
    onStart: () -> Unit,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onImportHeartRate: () -> Unit,
    onHeartRateSync: () -> Unit,
    onHeartRateAnalysis: () -> Unit,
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
    val downloaded = execution != null || (prescription != null && workout?.revision != null &&
        (!offline || workout.canStartFromCache()))
    val blocked = otherOpen && (execution == null || execution.state == ExecutionState.ready)
    val messages = if (showAction) listOfNotNull(
        (if (offline) "Connect and refresh to download this workout." else "Refresh the schedule to download this workout.")
            .takeUnless { downloaded },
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
        val recordedProgress = remember(workout?.componentResultsJson, prescription.components) {
            workout?.recordedStrengthProgress(prescription.components)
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
            actionEnabled = downloaded && !blocked && !busy && selectionLoaded && pendingJump == null &&
                (!loading || (execution != null && execution.state != ExecutionState.ready)),
            showAction = showAction,
            messages = messages,
            error = action?.error,
            recordedProgress = recordedProgress,
            onImportHeartRate = onImportHeartRate.takeIf { workout?.sessionId?.startsWith("v2-history:") != true && (workout?.status == "completed" || execution?.state == ExecutionState.synced) },
            onHeartRateSync = onHeartRateSync.takeIf { execution?.isV2Runtime != true && workout?.sessionId?.startsWith("v2-") != true && (workout?.status == "completed" || execution?.state == ExecutionState.synced) },
            onHeartRateAnalysis = onHeartRateAnalysis.takeIf { workout?.sessionId?.startsWith("v2-history:") != true && (workout?.status == "completed" || execution?.state == ExecutionState.synced) },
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
                Text("Workout unavailable. Refresh the schedule to try loading it again.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                WorkoutSecondaryButton("Refresh schedule", onClick = onRetry)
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



