package cloud.cyborgdev.paideuo

import android.app.DatePickerDialog
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.foundation.layout.width
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.ui.platform.LocalDensity
import java.time.temporal.TemporalAdjusters
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

data class ScheduleEntry(
    val id: String,
    val date: String,
    val title: String,
    val type: String?,
    val duration: String?,
    val status: String,
    val sessionLabel: String? = null,
    val trainingPeriod: String? = null,
    val optional: Boolean? = null,
)

internal data class TodaySummary(
    val restOnly: Boolean,
    val dayLabel: String?,
    val openWorkout: WorkoutExecution?,
    val featured: ScheduleEntry?,
    val upcoming: List<ScheduleEntry>,
    val history: List<ScheduleEntry>,
    val recovery: List<ScheduleEntry>,
)

internal fun ScheduleState.todaySummary(unfinished: WorkoutExecution?, executions: List<WorkoutExecution>): TodaySummary {
    val selectedDate = date.toString()
    val local = executions.filter { it.scheduledDate == selectedDate }.associateBy { it.sessionId }
    val openWorkout = unfinished?.takeIf { it.state == ExecutionState.active || it.state == ExecutionState.paused }
    val restOnly = isPrescribedRestDay &&
        openWorkout?.scheduledDate != selectedDate && local.values.none { it.state != ExecutionState.ready }
    val cachedIds = (preview?.cards?.map { it.id } ?: workouts.map { it.sessionId }).toSet()
    val titleCounts = workouts.groupingBy { it.title }.eachCount()
    val cached = preview?.cards?.let { cards ->
        val titleCounts = cards.groupingBy { it.title }.eachCount()
        cards.mapIndexed { position, card ->
            val status = when (local[card.id]?.state) {
                ExecutionState.finished -> "Saved on this device"
                ExecutionState.synced -> "Synced"
                else -> card.status.titleLabel()
            }
            card.entry().copy(status = status, sessionLabel = "Session ${position + 1}".takeIf { (titleCounts[card.title] ?: 0) > 1 })
        }
    } ?: workouts.map { workout ->
        val status = when (local[workout.sessionId]?.state) {
            ExecutionState.finished -> "Saved on this device"
            ExecutionState.synced -> "Synced"
            else -> workout.status.titleLabel()
        }
        ScheduleEntry(
            workout.sessionId, workout.date, workout.title,
            workout.prescriptionOrNull()?.sessionType?.value,
            workoutDuration(workout.durationMin, workout.durationMax), status,
            "Session ${workout.position + 1}".takeIf { (titleCounts[workout.title] ?: 0) > 1 },
        )
    }
    // The activated calendar preserves the original legacy identity under a
    // v2-history: prefix. A synced pre-cutover Room execution is not a second
    // workout. Prefer the canonical retained history card, but only for exact
    // owner/origin/date/identity matches with no local reconciliation pending.
    val localOnly = local.values.filter { attempt ->
        attempt.sessionId !in cachedIds &&
            attempt.state in listOf(ExecutionState.finished, ExecutionState.synced) &&
            !workouts.any { it.representsSyncedLegacyHistory(attempt) } &&
            preview?.cards.orEmpty().none { card ->
                preview?.day?.let { it.origin == attempt.origin && it.ownerId == attempt.ownerId && it.date == attempt.scheduledDate } == true &&
                card.id == "v2-history:${attempt.sessionId}" && card.status == "completed" &&
                    card.revision.startsWith("v2-history:") && card.scheduledDate == attempt.scheduledDate &&
                    attempt.state == ExecutionState.synced && attempt.cleanSyncedLegacyHistory()
            }
    }.map { attempt ->
        val snapshot = attempt.prescription
        ScheduleEntry(
            attempt.sessionId, attempt.scheduledDate, snapshot.title, snapshot.sessionType.value,
            workoutDuration(snapshot.plannedDurationMin, snapshot.plannedDurationMax),
            if (attempt.state == ExecutionState.synced) "Synced" else "Saved on this device",
        )
    }
    val entries = (cached + localOnly).filter { it.id != openWorkout?.sessionId }
    val (planned, unplanned) = entries.partition { it.status == "Planned" }
    val (recovery, history) = unplanned.partition { it.status == "Rest" }
    val featured = planned.firstOrNull().takeIf { openWorkout == null }
    val dayLabel = when {
        restOnly -> "Rest day"
        entries.any { it.status != "Rest" } || openWorkout?.scheduledDate == selectedDate -> "Training day"
        loading && workouts.isEmpty() -> null
        else -> "Training schedule"
    }
    val upcoming = if (featured == null) planned else planned.drop(1)
    return TodaySummary(restOnly, dayLabel, openWorkout, featured, upcoming, history, recovery)
}

private fun CachedWorkout.representsSyncedLegacyHistory(attempt: WorkoutExecution): Boolean {
    if (status != "completed" || revision?.startsWith("v2-history:") != true ||
        sessionId != "v2-history:${attempt.sessionId}" ||
        origin != attempt.origin || ownerId != attempt.ownerId || date != attempt.scheduledDate ||
        attempt.state != ExecutionState.synced
    ) return false

    // A previously marked synced execution may still need strength-set
    // follow-up or reconciliation. Retain that local card rather than hiding it.
    return attempt.cleanSyncedLegacyHistory()
}

private fun WorkoutExecution.cleanSyncedLegacyHistory(): Boolean = runCatching {
        val progress = this.progress
        !needsStrengthSetSync && progress.syncPayload == null &&
            !progress.editsAfterSyncAttempt && progress.conflictRevision == null && !progress.reviewing
    }.getOrDefault(false)

// Both the preview and its full list are strictly later than the selected day.
internal fun ScheduleState.laterScheduleEntries(): List<ScheduleEntry> {
    val selectedDate = date.toString()
    val sessions = upcoming.filter { it.date > selectedDate && it.status in setOf("Planned", "Rest") }
    val rest = nativeContext?.restDays.orEmpty().filter { day ->
        day.date > selectedDate && sessions.none { it.date == day.date }
    }.map {
        ScheduleEntry(NATIVE_REST_MENU, it.date, "Rest day", "mobility", null, "Rest")
    }
    return (sessions + rest).sortedBy { it.date }.distinctBy { it.date to it.id }
}

private const val UPCOMING_PREVIEW_COUNT = 3

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TodayScreen(
    state: ScheduleState,
    unfinished: WorkoutExecution?,
    executions: List<WorkoutExecution>,
    onDate: (LocalDate) -> Unit,
    onSignOut: () -> Unit,
    onSettings: () -> Unit,
    onWorkout: (String, String, Boolean) -> Unit,
    onMenu: (String) -> Unit,
    onRecovery: (String, String) -> Unit,
    onTab: (TrainTab) -> Unit,
    onLogMeal: () -> Unit,
    onViewAllUpcoming: (String) -> Unit,
) {
    val date = state.date.toString()
    val summary = remember(state, unfinished, executions) { state.todaySummary(unfinished, executions) }
    val today = LocalDate.now()
    val isToday = state.date == today
    var lastDayLabel by rememberSaveable { mutableStateOf("") }
    SideEffect { summary.dayLabel?.let { lastDayLabel = it } }
    val listState = rememberLazyListState()
    val refreshState = rememberPullToRefreshState()
    val selectDate: (LocalDate) -> Unit = { selectedDate ->
        if (selectedDate != state.date) listState.requestScrollToItem(0)
        onDate(selectedDate)
    }

    val native = nativeTodayState(state, summary, executions, isToday)
    val nativeDay = state.preview?.cards.orEmpty().any { it.id.startsWith("v2-runtime:") } ||
        state.workouts.any { it.sessionId.startsWith("v2-runtime:") } ||
        executions.any { it.isV2Runtime && it.scheduledDate == date }
    fun openEntry(entry: ScheduleEntry) {
        if (entry.id.startsWith("v2-runtime:") || (nativeDay && entry.date == date && entry.status == "Planned")) onMenu(entry.date)
        else onWorkout(entry.date, entry.id, false)
    }
    val later = state.laterScheduleEntries()
    val history = summary.history.filter { it.id != (native as? NativeTodayState.Completion)?.sessionId }
    PullToRefreshBox(
        isRefreshing = state.loading,
        onRefresh = { onDate(state.date) },
        modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding(),
        state = refreshState,
        indicator = {},
    ) {
        val pullProgress = refreshState.distanceFraction.coerceIn(0f, 1f)
        LazyColumn(
            Modifier.fillMaxSize(),
            state = listState,
            contentPadding = PaddingValues(start = 20.dp, top = 12.dp, end = 20.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item(key = "today-header") {
                ScheduleHeader(state.date, state.loading, selectDate, onSignOut, onSettings)
                PaideuoTitle(
                    title = "Schedule",
                    context = summary.dayLabel ?: lastDayLabel,
                    subtitle = state.date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)),
                    modifier = Modifier.padding(top = 16.dp, bottom = 6.dp),
                    titleStyle = MaterialTheme.typography.headlineLarge.copy(fontSize = 36.sp, lineHeight = 40.sp),
                )
            }
            item(key = "today-week") { ScheduleWeek(state.date, today, selectDate, modifier = Modifier.padding(bottom = 6.dp)) }
            summary.openWorkout?.let { open ->
                item(key = "today-open-workout") {
                    OpenWorkoutCard(
                        open,
                        offline = state.offline,
                        showDate = open.scheduledDate != date,
                        onResume = { onWorkout(open.scheduledDate, open.sessionId, true) },
                        context = state.nativeContext?.workouts?.find { it.sessionId == open.sessionId },
                        onMenu = if (open.isV2Runtime || (nativeDay && open.scheduledDate == date)) ({ onMenu(open.scheduledDate) }) else null,
                    )
                }
            }
            if (state.loading || pullProgress > 0f) item(key = "today-loading") {
                Box(
                    Modifier.fillMaxWidth().padding(vertical = 24.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    if (state.loading) CircularProgressIndicator(Modifier.size(28.dp))
                    else CircularProgressIndicator(progress = { pullProgress }, modifier = Modifier.size(28.dp))
                }
            }
            if (state.revisionConflicts.isNotEmpty()) item(key = "today-revision-conflicts") {
                PaideuoPanel(modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
                    Text("Schedule revision needs attention", color = MaterialTheme.colorScheme.error)
                    state.revisionConflicts.forEach { conflict ->
                        Text(conflict.message, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    WorkoutSecondaryButton("Review saved workout") {
                        onWorkout(state.revisionConflicts.first().date, v2RuntimeSessionId(state.revisionConflicts.first().executionId), false)
                    }
                }
            }
            if (state.unavailable) item(key = "today-schedule-notice") {
                val message = checkNotNull(state.notice)
                PaideuoPanel(modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
                    Text(message, color = if (state.offline) MaterialTheme.colorScheme.onSurfaceVariant
                        else MaterialTheme.colorScheme.error)
                    WorkoutSecondaryButton(if (state.offline) "Refresh schedule" else "Retry schedule") { onDate(state.date) }
                }
            }
            if (summary.restOnly) {
                item(key = "today-rest") {
                    HighlightedWorkoutCard("Rest day", null, null, if (state.nativeRest?.protectedRest == false) "Scheduled rest" else "Protected rest", PaideuoIcon.Clock) {
                        Text(if (isToday) "No required training today." else "No required training on this date.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                        state.nativeRest?.let {
                            Text("Day ${it.day} of ${it.dayCount} · ${it.cycleName}", color = PaideuoPale)
                        }
                        WorkoutPrimaryButton("Training menu", true, PaideuoIcon.Forward) {
                            onRecovery(date, state.workouts.firstOrNull()?.sessionId ?: NATIVE_REST_MENU)
                        }
                    }
                }
            }
            if (native == NativeTodayState.Unactivated) {
                item(key = "today-unactivated") {
                    PaideuoPanel {
                        Text("No active program", style = MaterialTheme.typography.titleLarge)
                        Text("Publish and activate your program on the web to schedule training.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    TodaySectionHeading("Daily actions")
                    WorkoutSecondaryButton("Daily check-in") { onTab(TrainTab.CheckIn) }
                    WorkoutSecondaryButton("Measure") { onTab(TrainTab.Measure) }
                    WorkoutSecondaryButton("Refresh schedule") { onDate(state.date) }
                }
            }
            if (native != NativeTodayState.Unactivated) {
                (native as? NativeTodayState.Completion)?.execution?.let { execution ->
                    item(key = "native-completion") {
                        HighlightedWorkoutCard(execution.prescription.title, execution.prescription.sessionType.value,
                            "${execution.elapsedMs / 60_000} min",
                            if (execution.state == ExecutionState.finished) "Saved to device" else "Completed", PaideuoIcon.Check) {
                            WorkoutPrimaryButton("Training menu", true, PaideuoIcon.Forward) { onMenu(execution.scheduledDate) }
                        }
                    }
                }
                if (!summary.restOnly && !state.unavailable && !state.loading && summary.featured == null && summary.upcoming.isEmpty() &&
                    summary.history.isEmpty() && summary.recovery.isEmpty() && summary.openWorkout?.scheduledDate != date
                ) {
                    item(key = "today-empty") {
                        PaideuoPanel {
                            Text("No workouts scheduled.", style = MaterialTheme.typography.titleLarge)
                            Text("Choose another day, or refresh to check for new training sessions.",
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                            WorkoutSecondaryButton("Refresh schedule") { onDate(state.date) }
                        }
                    }
                }
                summary.featured?.let { featured ->
                    item(key = "workout-${featured.id}") {
                        FeaturedWorkoutCard(featured,
                            native = state.workouts.find { it.sessionId == featured.id && it.sessionId.startsWith("v2-runtime:") },
                            context = state.nativeContext?.workouts?.find { it.sessionId == featured.id },
                            isToday = isToday, dayMenu = nativeDay) { openEntry(featured) }
                    }
                }
                if (summary.upcoming.isNotEmpty()) {
                    item(key = "today-remaining") {
                        TodaySectionHeading(if (isToday) "Remaining today" else "Sessions on this date")
                    }
                    items(summary.upcoming, key = { "workout-${it.date}-${it.id}" }) { entry ->
                        ScheduledWorkout(entry) { openEntry(entry) }
                    }
                }
                if (!summary.restOnly && summary.recovery.isNotEmpty()) {
                    item(key = "today-recovery") { TodaySectionHeading("Scheduled recovery") }
                    items(summary.recovery, key = { "workout-${it.id}" }) { entry ->
                        ScheduledWorkout(entry) { onRecovery(entry.date, entry.id) }
                    }
                }
            }
            if (history.isNotEmpty()) {
                item(key = "today-history") {
                    TodaySectionHeading(if (isToday) "Today's results" else "Results on this date")
                }
                items(history, key = { "workout-${it.id}" }) { entry ->
                    ScheduledWorkout(entry) { openEntry(entry) }
                }
            }
            if (native != NativeTodayState.Unactivated) {
                item(key = "today-shortcuts") { TodayShortcuts(onTab, onLogMeal) }
            }
            if (later.isNotEmpty()) {
                item(key = "later-heading") {
                    Row(
                        Modifier.fillMaxWidth().padding(top = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Upcoming days", Modifier.weight(1f).semantics { heading() },
                            style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold))
                        TextButton(onClick = { onViewAllUpcoming(date) }) {
                            Text("View all")
                            PaideuoGlyph(PaideuoIcon.Forward, tint = PaideuoMint)
                        }
                    }
                    upcomingRangeLabel(later)?.let {
                        Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                    }
                }
                items(later.take(UPCOMING_PREVIEW_COUNT), key = { "later-${it.date}-${it.id}" }) { entry ->
                    ScheduledWorkout(entry, showDate = true) { selectDate(LocalDate.parse(entry.date)) }
                }
            }
        }
    }
}

@Composable
private fun TodaySectionHeading(title: String) {
    Text(title, Modifier.padding(top = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
}

@Composable
private fun TodayShortcuts(onTab: (TrainTab) -> Unit, onLogMeal: () -> Unit) {
    val surface = MaterialTheme.colorScheme
    val colors = ButtonDefaults.filledTonalButtonColors(
        containerColor = surface.surfaceVariant, contentColor = surface.onSurface,
    )
    Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilledTonalButton(
            onClick = { onTab(TrainTab.Measure) }, modifier = Modifier.weight(1f),
            shape = MaterialTheme.shapes.medium, colors = colors,
        ) {
            ScheduleGlyph(TrainTab.Measure.glyph, surface.onSurface, Modifier.size(18.dp))
            Text("Measure", Modifier.padding(start = 6.dp))
        }
        FilledTonalButton(
            onClick = onLogMeal, modifier = Modifier.weight(1f),
            shape = MaterialTheme.shapes.medium, colors = colors,
        ) {
            PaideuoGlyph(PaideuoIcon.Plus)
            Text("Log a meal", Modifier.padding(start = 6.dp))
        }
    }
}

@Composable
internal fun UpcomingScheduleScreen(
    entries: List<ScheduleEntry>,
    selectedDate: LocalDate,
    onBack: () -> Unit,
    onEntry: (ScheduleEntry) -> Unit,
) {
    val range = remember(entries) { upcomingRangeLabel(entries) }
    PaideuoScreen(header = { PaideuoHeader("Back to schedule", onBack, showTrain = false) }, contentSpacing = 10.dp) {
        PaideuoTitle(
            title = "Upcoming days",
            context = "After ${selectedDate.format(DateTimeFormatter.ofPattern("EEE, MMM d"))}",
            subtitle = range,
            modifier = Modifier.padding(top = 8.dp, bottom = 6.dp),
            titleStyle = MaterialTheme.typography.headlineLarge.copy(fontSize = 34.sp, lineHeight = 38.sp),
        )
        if (entries.isEmpty()) {
            PaideuoPanel {
                Text("No upcoming workouts scheduled.", style = MaterialTheme.typography.titleMedium)
            }
        } else {
            entries.forEach { entry ->
                ScheduledWorkout(entry, showDate = true) { onEntry(entry) }
            }
        }
    }
}

@Composable
private fun ScheduleHeader(date: LocalDate, loading: Boolean, onDate: (LocalDate) -> Unit,
    onSignOut: () -> Unit, onSettings: () -> Unit) {
    val context = LocalContext.current
    var menu by rememberSaveable { mutableStateOf(false) }
    PaideuoHeader(showTrain = false) {
        Box {
            TextButton(onClick = { menu = true }, contentPadding = PaddingValues(start = 8.dp, end = 4.dp)) {
                PaideuoGlyph(PaideuoIcon.Train, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(
                    "TRAIN",
                    Modifier.padding(start = 4.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.labelMedium.copy(letterSpacing = 0.8.sp),
                )
                Icon(
                    painterResource(PaideuoIcon.More.drawable),
                    contentDescription = "Schedule options",
                    modifier = Modifier.padding(start = 6.dp).size(16.dp),
                )
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text("Change date") }, onClick = {
                    menu = false
                    DatePickerDialog(context, { _, year, month, day ->
                        onDate(LocalDate.of(year, month + 1, day))
                    }, date.year, date.monthValue - 1, date.dayOfMonth).show()
                })
                DropdownMenuItem(text = { Text("Refresh") }, enabled = !loading, onClick = {
                    menu = false
                    onDate(date)
                })
                DropdownMenuItem(text = { Text("Settings") }, onClick = {
                    menu = false
                    onSettings()
                })
                DropdownMenuItem(text = { Text("Sign out") }, onClick = {
                    menu = false
                    onSignOut()
                })
            }
        }
    }
}

@Composable
internal fun RestDayScreen(
    date: LocalDate,
    restSessions: List<CachedWorkout>,
    header: @Composable () -> Unit,
    onBack: () -> Unit,
    next: ScheduleEntry?,
    nativeRest: V2RestDay? = null,
    protectedRest: Boolean = true,
    recoverySnapshot: RecoverySnapshot? = null,
    recoveryLoading: Boolean = false,
    onTab: (TrainTab) -> Unit,
) {
    PaideuoScreen(header = header, contentSpacing = 12.dp, footerDivider = false,
        footer = { DayMenuButton("Back to schedule", modifier = Modifier.fillMaxWidth(), onClick = onBack) }) {
        DayMenuHeading("Rest day", "SCHEDULE", date, nativeRest?.let { dayCycleLabel(it.day, it.dayCount) }, onBack)
        DayMenuPanel(padding = 14, spacing = 4, accent = Color(0xFFC7B8FF)) {
            Text(if (protectedRest) {
                if (nativeRest?.protectedRest == false) "Scheduled rest" else "Protected rest"
            } else "Scheduled recovery", style = MaterialTheme.typography.titleMedium, color = Color(0xFFC7B8FF))
            Text(if (protectedRest) "No required training today. Keep the day free for recovery."
                else "This scheduled entry is reserved for recovery.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        TodaySectionHeading("Recovery")
        restSessions.flatMap { listOf(it.description.trim(), it.notes.trim()) }.filter { it.isNotEmpty() }.distinct().forEach {
            PaideuoPanel { Text(it) }
        }
        val assignment = nativeRest?.recovery
        if (nativeRest != null && assignment?.state != "unassigned") {
            val snapshot = recoverySnapshot?.takeIf { assignment != null && it.matches(assignment, date.toString()) }
            DayMenuPanel(padding = 12, spacing = 6) {
                Text(assignment?.title ?: "Recovery prescription", style = MaterialTheme.typography.titleMedium)
                if (snapshot != null) {
                    Text(snapshot.purpose, style = MaterialTheme.typography.bodySmall)
                    snapshot.activities.forEach { activity ->
                        Text(listOfNotNull(activity.title, activity.durationMinutes?.let { "$it min" }).joinToString(" · "),
                            style = MaterialTheme.typography.titleSmall)
                        activity.instructions?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                    }
                    if (snapshot.assessments.isNotEmpty())
                        Text("Assess: " + snapshot.assessments.joinToString("; "), style = MaterialTheme.typography.bodySmall)
                } else Text(if (recoveryLoading) "Loading recovery prescription…" else "Recovery prescription unavailable. Refresh the schedule.",
                    style = MaterialTheme.typography.bodySmall)
            }
        } else {
            DayMenuPanel(padding = 10, spacing = 4) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    WorkoutTile("mobility")
                    Column(Modifier.weight(1f)) {
                        Text("Gentle activity", style = MaterialTheme.typography.titleMedium)
                        Text("An easy walk or relaxed mobility", style = MaterialTheme.typography.bodySmall)
                    }
                    Text("Optional", color = Color(0xFFC7B8FF), style = MaterialTheme.typography.labelSmall)
                }
            }
        }
        next?.let {
            DayMenuPanel(padding = 12, spacing = 4) {
                Text("Next training", style = MaterialTheme.typography.titleMedium)
                Text(listOfNotNull(LocalDate.parse(it.date).format(DateTimeFormatter.ofPattern("EEEE")), it.title, it.duration).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        DayMenuButton("Daily check-in", modifier = Modifier.fillMaxWidth()) { onTab(TrainTab.CheckIn) }
    }
}

@Composable
internal fun HighlightedWorkoutCard(
    title: String,
    type: String?,
    duration: String?,
    status: String,
    icon: PaideuoIcon,
    showMetadata: Boolean = true,
    content: @Composable () -> Unit,
) {
    PaideuoPanel(highlighted = true, decoration = Modifier.scheduleWave()) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PaideuoGlyph(icon, tint = PaideuoMint)
            Text(
                status.uppercase(Locale.getDefault()),
                color = PaideuoMint,
                style = MaterialTheme.typography.labelMedium.copy(letterSpacing = 0.8.sp),
            )
        }
        Text(
            title,
            style = MaterialTheme.typography.headlineSmall.copy(fontSize = 28.sp, lineHeight = 34.sp),
            modifier = Modifier.semantics { heading() },
        )
        if (showMetadata) WorkoutMetadata(type, duration, style = MaterialTheme.typography.bodyMedium)
        content()
    }
}

@Composable
private fun FeaturedWorkoutCard(entry: ScheduleEntry, native: CachedWorkout?, context: V2TrainingDay?, isToday: Boolean, dayMenu: Boolean, onOpen: () -> Unit) {
    HighlightedWorkoutCard(
        entry.title,
        entry.type,
        entry.duration,
        if (isToday) "Today's workout" else "Scheduled workout",
        if (isToday) PaideuoIcon.Play else PaideuoIcon.Clock,
        showMetadata = false,
    ) {
        WorkoutSummary(entry.type, entry.duration)
        if (context != null || native != null) Row(verticalAlignment = Alignment.CenterVertically) {
            Text(context?.compactCycleLabel().orEmpty(), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = PaideuoPale)
            native?.prescriptionOrNull()?.let { Text("${it.components.size} components", style = MaterialTheme.typography.bodySmall, color = PaideuoPale) }
        }
        entry.sessionLabel?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        WorkoutPrimaryButton(if (dayMenu) "Training menu" else "View workout", enabled = true, icon = PaideuoIcon.Forward, onClick = onOpen)
    }
}

@Composable
private fun OpenWorkoutCard(execution: WorkoutExecution, offline: Boolean, showDate: Boolean, onResume: () -> Unit, context: V2TrainingDay?, onMenu: (() -> Unit)?) {
    val snapshot = remember(execution.prescriptionJson) { execution.prescription }
    val progress = remember(execution.progressJson) { execution.progress }
    val targetSets = snapshot.components.sumOf { if (it.isStrength) it.setTarget ?: 0 else 0 }
    val completedSets = progress.components.values.sumOf { it.sets.size }
    val status = when {
        progress.reviewing -> "Ready for review"
        execution.state == ExecutionState.paused -> "Paused"
        else -> "In progress"
    }
    HighlightedWorkoutCard(
        title = snapshot.title,
        type = snapshot.sessionType.value,
        duration = workoutDuration(snapshot.plannedDurationMin, snapshot.plannedDurationMax),
        status = status,
        icon = if (execution.state == ExecutionState.paused) PaideuoIcon.Pause else PaideuoIcon.Play,
        showMetadata = false,
    ) {
        if (showDate) {
            Text(LocalDate.parse(execution.scheduledDate).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)))
        }
        WorkoutSummary(snapshot.sessionType.value, null, context?.compactCycleLabel())
        if (execution.isV2Runtime && offline) {
            Text("Offline mode · Your progress is saved on this device. Sync automatically when connected.",
                color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            progress.selected?.takeIf { it in snapshot.components.indices }?.let {
                Text("Component ${it + 1} of ${snapshot.components.size}", style = MaterialTheme.typography.bodySmall)
            }
        }
        context?.let { Text(it.compactCycleLabel(), color = PaideuoPale) }
        if (execution.isV2Runtime && snapshot.components.isNotEmpty()) {
            val completed = snapshot.components.indices.count { progress.component(it).status == ComponentStatus.Complete }
            val fraction = completed.toFloat() / snapshot.components.size
            Row {
                Text("$completed of ${snapshot.components.size} components completed", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                Text("${(fraction * 100).toInt()}%", style = MaterialTheme.typography.bodySmall)
            }
            PaideuoProgress({ fraction })
        } else if (targetSets > 0) {
            val logged = snapshot.components.withIndex().sumOf { (index, component) ->
                if (component.isStrength && component.setTarget != null) progress.component(index).sets.size else 0
            }
            val fraction = (logged.toFloat() / targetSets).coerceIn(0f, 1f)
            Row {
                Text("$logged of $targetSets sets completed", Modifier.weight(1f), color = PaideuoPale,
                    style = MaterialTheme.typography.bodySmall)
                Text("${(fraction * 100).toInt()}%", color = PaideuoPale, style = MaterialTheme.typography.bodySmall)
            }
            PaideuoProgress({ fraction })
        } else if (completedSets > 0) {
            Text("$completedSets sets completed", color = PaideuoPale)
        }
        WorkoutPrimaryButton(if (progress.reviewing) "Review workout" else if (execution.isV2Runtime && offline) "Continue workout" else "Resume workout",
            true, icon = PaideuoIcon.Play, onClick = onResume)
        onMenu?.let {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                TextButton(onClick = it) {
                    Text("Training menu", color = PaideuoMint)
                    PaideuoGlyph(PaideuoIcon.Forward, tint = PaideuoMint)
                }
            }
        }
    }
}

@Composable
private fun WorkoutSummary(primary: String?, duration: String?, secondary: String? = null) {
    val summary = listOfNotNull(primary?.titleLabel(), duration, secondary).filter { it.isNotBlank() }
    if (summary.isEmpty()) return
    Text(summary.joinToString(" · "), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
}

private fun upcomingRangeLabel(entries: List<ScheduleEntry>): String? {
    val dates = entries.mapNotNull { runCatching { LocalDate.parse(it.date) }.getOrNull() }
    if (dates.isEmpty()) return null
    val first = dates.minOrNull() ?: return null
    val last = dates.maxOrNull() ?: return null
    val formatter = DateTimeFormatter.ofPattern("EEE, MMM d")
    return if (first == last) first.format(formatter) else "${first.format(formatter)} - ${last.format(formatter)}"
}

@Composable
private fun ScheduleWeek(
    date: LocalDate,
    today: LocalDate,
    onDate: (LocalDate) -> Unit,
    modifier: Modifier = Modifier,
) {
    val monday = date.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val minimum = 48.dp * LocalDensity.current.fontScale
        val gap = if (maxWidth >= minimum * 7 + 36.dp) 6.dp else 2.dp
        val dayWidth = ((maxWidth - gap * 6) / 7).coerceAtLeast(minimum)
        val index = if (dayWidth * 7 + gap * 6 > maxWidth + 0.5.dp) date.dayOfWeek.value - 1 else 0
        val weekState = rememberLazyListState(initialFirstVisibleItemIndex = index)
        LaunchedEffect(date, index) {
            if (index !in weekState.layoutInfo.visibleItemsInfo.map { it.index }) {
                weekState.scrollToItem(index)
            }
        }
        LazyRow(state = weekState, horizontalArrangement = Arrangement.spacedBy(gap)) {
            items(7) { index ->
                val day = monday.plusDays(index.toLong())
                val picked = day == date
                val currentDay = day == today
                val dateLabel = day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL))
                Surface(
                    onClick = { onDate(day) },
                    modifier = Modifier.width(dayWidth).heightIn(min = 52.dp).semantics {
                        contentDescription = if (currentDay) "Today, $dateLabel" else dateLabel
                        selected = picked
                    },
                    shape = MaterialTheme.shapes.medium,
                    color = if (picked) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, if (picked) Color(0xFF286C66) else MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Column(
                        Modifier.padding(horizontal = 4.dp, vertical = 6.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Text(day.dayOfWeek.getDisplayName(java.time.format.TextStyle.NARROW, java.util.Locale.getDefault()),
                            style = MaterialTheme.typography.labelSmall,
                            color = if (picked) PaideuoPale else MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(day.dayOfMonth.toString(), style = MaterialTheme.typography.titleMedium.copy(fontSize = 17.sp),
                            color = if (picked) PaideuoMint else MaterialTheme.colorScheme.onSurface)
                        Box(Modifier.size(4.dp).background(if (currentDay) PaideuoMint else Color.Transparent, CircleShape))
                    }
                }
            }
        }
    }
}

@Composable
private fun ScheduledWorkout(entry: ScheduleEntry, showDate: Boolean = false, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth().heightIn(min = 54.dp).semantics {
            entry.sessionLabel?.let { stateDescription = it }
        },
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Row(
            Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            WorkoutTile(if (entry.status == "Rest") "mobility" else entry.type)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(entry.title, style = MaterialTheme.typography.titleMedium)
                if (showDate) Text(LocalDate.parse(entry.date).format(DateTimeFormatter.ofPattern("EEE, MMM d")),
                    color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                WorkoutMetadata(entry.type, entry.duration)
                if (entry.status != "Planned") Text(entry.status, color = PaideuoPale)
            }
            PaideuoGlyph(PaideuoIcon.Forward, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun WorkoutMetadata(
    type: String?,
    duration: String?,
    style: TextStyle = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, lineHeight = 18.sp),
) {
    if (type == null && duration == null) return
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        type?.let { Text(it.titleLabel(), color = color, style = style) }
        if (duration != null) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                if (type != null) Text("·", color = PaideuoPale, style = style)
                ScheduleGlyph("clock", color, Modifier.size(12.dp))
                Text(duration, color = color, style = style)
            }
        }
    }
}

internal fun Modifier.scheduleWave() = drawBehind {
    val width = size.width
    val height = size.height
    repeat(12) { index ->
        val shift = height * index * 0.035f
        val wave = Path().apply {
            moveTo(width * 0.48f, height * 0.68f + shift)
            cubicTo(width * 0.73f, height * 0.70f + shift,
                width * 0.73f, -height * 0.04f + shift,
                width, -height * 0.06f + shift)
        }
        drawPath(wave, color = PaideuoMint.copy(alpha = 0.18f),
            style = androidx.compose.ui.graphics.drawscope.Stroke(width = 0.7.dp.toPx()))
    }
}
