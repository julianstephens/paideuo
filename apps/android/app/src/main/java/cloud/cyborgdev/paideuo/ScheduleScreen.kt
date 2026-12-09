package cloud.cyborgdev.paideuo

import android.app.DatePickerDialog
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.foundation.layout.width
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

private data class ScheduleEntry(
    val id: String,
    val date: String,
    val title: String,
    val type: String?,
    val duration: String?,
    val status: String,
    val sessionLabel: String? = null,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ScheduleScreen(
    state: ScheduleState,
    unfinished: WorkoutExecution?,
    executions: List<WorkoutExecution>,
    onDate: (LocalDate) -> Unit,
    onSignOut: () -> Unit,
    onWorkout: (String, String, Boolean) -> Unit,
) {
    val date = state.date.toString()
    val refresh = { onDate(state.date) }
    val header: @Composable () -> Unit = { ScheduleHeader(state.date, state.loading, onDate, onSignOut) }
    val restDay = state.isPrescribedRestDay &&
        unfinished?.scheduledDate != date && executions.none {
            it.scheduledDate == date && it.state != ExecutionState.ready
        }
    var showWeek by rememberSaveable { mutableStateOf(false) }
    if (restDay) {
        PullToRefreshBox(
            isRefreshing = state.loading,
            onRefresh = refresh,
            modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 20.dp, vertical = 8.dp),
        ) {
            RestDayScreen(
                date = state.date,
                restSessions = state.workouts,
                header = {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        header()
                        if (showWeek) ScheduleWeek(state.date, onDate)
                    }
                },
                weekActionLabel = if (showWeek) "Hide week" else "View the week",
                onWeekAction = { showWeek = !showWeek },
            ) {
                if (state.error) Text("Showing saved schedule. Refresh failed.", color = MaterialTheme.colorScheme.error)
                if (unfinished != null) {
                    OpenWorkoutCard(unfinished, showDate = true) {
                        onWorkout(unfinished.scheduledDate, unfinished.sessionId, true)
                    }
                }
            }
        }
        return
    }
    val entries = remember(state.workouts, executions, date, unfinished?.sessionId) {
        val local = executions.filter { it.scheduledDate == date }.associateBy { it.sessionId }
        val cachedIds = state.workouts.map { it.sessionId }.toSet()
        val titleCounts = state.workouts.groupingBy { it.title }.eachCount()
        val cached = state.workouts.map { workout ->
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
        val localOnly = local.values.filter { it.sessionId !in cachedIds }.map { attempt ->
            val snapshot = attempt.prescription
            ScheduleEntry(
                attempt.sessionId, attempt.scheduledDate, snapshot.title, snapshot.sessionType.value,
                workoutDuration(snapshot.plannedDurationMin, snapshot.plannedDurationMax),
                if (attempt.state == ExecutionState.synced) "Synced" else "Saved on this device",
            )
        }
        (cached + localOnly).filter { it.id != unfinished?.sessionId }
    }
    val featured = if (unfinished == null) entries.firstOrNull { it.status == "Planned" } else null
    val remaining = if (featured == null) entries else entries.filterNot { it.id == featured.id }
    val planned = remaining.count { it.status == "Planned" }
    val isToday = state.date == LocalDate.now()

    PullToRefreshBox(
        isRefreshing = state.loading,
        onRefresh = refresh,
        modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding(),
    ) {
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 20.dp, top = 12.dp, end = 20.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                header()
                PaideuoTitle(
                    title = if (isToday) "Today" else "Schedule",
                    context = if (entries.any { it.status != "Rest" } || unfinished?.scheduledDate == date) {
                        "Training day"
                    } else "Training schedule",
                    subtitle = state.date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)),
                    modifier = Modifier.padding(top = 16.dp, bottom = 6.dp),
                    titleStyle = MaterialTheme.typography.headlineLarge.copy(fontSize = 36.sp, lineHeight = 40.sp),
                )
            }
            item { ScheduleWeek(state.date, onDate, modifier = Modifier.padding(bottom = 6.dp)) }
            if (unfinished != null) {
                item {
                    OpenWorkoutCard(
                        unfinished,
                        showDate = unfinished.scheduledDate != date,
                        onResume = { onWorkout(unfinished.scheduledDate, unfinished.sessionId, true) },
                    )
                }
            }
            if (state.error || !state.loading && entries.isEmpty() && unfinished?.scheduledDate != date) {
                item {
                    val message = when {
                        state.error && state.workouts.isEmpty() -> "Could not load the schedule."
                        state.error -> "Showing saved workouts. Refresh failed."
                        else -> "No workouts scheduled."
                    }
                    PaideuoPanel(highlighted = !state.error) {
                        Text(message, style = MaterialTheme.typography.titleLarge)
                    }
                }
            }
            if (featured != null) {
                item(key = featured.id) {
                    FeaturedWorkoutCard(featured) { onWorkout(featured.date, featured.id, false) }
                }
            }
            if (remaining.isNotEmpty()) {
                item {
                    Row(
                        Modifier.fillMaxWidth().padding(top = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Up next", Modifier.weight(1f).semantics { heading() },
                            style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold))
                        if (planned > 0) {
                            Text("$planned planned", color = PaideuoMint, style = MaterialTheme.typography.labelMedium)
                        }
                    }
                }
            }
            itemsIndexed(remaining, key = { _, entry -> entry.id }) { _, entry ->
                ScheduledWorkout(entry) { onWorkout(entry.date, entry.id, false) }
            }
        }
    }
}

@Composable
private fun ScheduleHeader(date: LocalDate, loading: Boolean, onDate: (LocalDate) -> Unit, onSignOut: () -> Unit) {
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
    onWeekAction: () -> Unit,
    weekActionLabel: String = "View the week",
    restOnly: Boolean = true,
    extraContent: @Composable () -> Unit = {},
) {
    val isToday = date == LocalDate.now()
    val dateLabel = date.format(DateTimeFormatter.ofPattern("EEEE · MMMM d", Locale.getDefault()))
    val notes = restSessions.flatMap { listOf(it.description.trim(), it.notes.trim()) }
        .filter { it.isNotEmpty() }.distinct()
    PaideuoScreen(
        header = header,
        footer = { WorkoutPrimaryButton(weekActionLabel, enabled = true, onClick = onWeekAction) },
        footerDivider = false,
    ) {
        PaideuoTitle(
            title = "Rest day",
            context = dateLabel,
            subtitle = "Recovery is scheduled training.",
            modifier = Modifier.padding(top = 8.dp, bottom = 20.dp),
        )
        PaideuoPanel(highlighted = true, bordered = false) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.weight(1f)) { PaideuoStatus("Rest day") }
                Text("Prescribed", style = MaterialTheme.typography.labelMedium, color = PaideuoMint)
            }
            Text(
                when {
                    !restOnly -> "Scheduled recovery"
                    isToday -> "No workout today"
                    else -> "No workout scheduled"
                },
                modifier = Modifier.padding(top = 12.dp),
                style = MaterialTheme.typography.headlineSmall,
            )
            Text(
                if (restOnly) {
                    "Your schedule reserves this day for recovery. There are no sets or aerobic targets to complete."
                } else "This scheduled entry is reserved for recovery.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (notes.isNotEmpty()) PaideuoPanel(bordered = false) {
            Text("Schedule notes", style = MaterialTheme.typography.titleMedium)
            notes.forEach { Text(it, style = MaterialTheme.typography.bodyMedium) }
        }
        Text(
            "Rest is not a missed session.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        extraContent()
    }
}

@Composable
private fun HighlightedWorkoutCard(
    title: String,
    type: String?,
    duration: String?,
    status: String,
    icon: PaideuoIcon,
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
        WorkoutMetadata(type, duration, style = MaterialTheme.typography.bodyMedium)
        content()
    }
}

@Composable
private fun FeaturedWorkoutCard(entry: ScheduleEntry, onOpen: () -> Unit) {
    HighlightedWorkoutCard(entry.title, entry.type, entry.duration, "Next workout", PaideuoIcon.Clock) {
        entry.sessionLabel?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        WorkoutPrimaryButton("View workout", enabled = true, icon = PaideuoIcon.Forward, onClick = onOpen)
    }
}

@Composable
private fun OpenWorkoutCard(execution: WorkoutExecution, showDate: Boolean, onResume: () -> Unit) {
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
    ) {
        if (showDate) {
            Text(LocalDate.parse(execution.scheduledDate).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)))
        }
        if (targetSets > 0) {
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
        WorkoutPrimaryButton(if (progress.reviewing) "Review workout" else "Resume workout",
            true, icon = PaideuoIcon.Play, onClick = onResume)
    }
}

@Composable
private fun ScheduleWeek(date: LocalDate, onDate: (LocalDate) -> Unit, modifier: Modifier = Modifier) {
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
                Surface(
                    onClick = { onDate(day) },
                    modifier = Modifier.width(dayWidth).heightIn(min = 52.dp).semantics {
                        contentDescription = day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL))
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
                    }
                }
            }
        }
    }
}

@Composable
private fun ScheduledWorkout(entry: ScheduleEntry, onClick: () -> Unit) {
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
            WorkoutTile(entry.type)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(entry.title, style = MaterialTheme.typography.titleMedium)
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

private fun Modifier.scheduleWave() = drawBehind {
    val width = size.width
    val height = size.height
    val wave = Path().apply {
        moveTo(width * 0.88f, 0f)
        cubicTo(width * 0.81f, height * 0.15f, width * 0.84f, height * 0.31f, width * 0.62f, height * 0.52f)
        cubicTo(width * 0.79f, height * 0.34f, width * 0.88f, height * 0.24f, width, height * 0.2f)
        lineTo(width, 0f)
        close()
    }
    drawPath(wave, Brush.linearGradient(
        listOf(Color.Transparent, Color(0xFF32E2D4).copy(alpha = 0.24f)),
        start = Offset(width * 0.64f, height * 0.5f),
        end = Offset(width, 0f),
    ))
}
