package cloud.cyborgdev.paideuo

import android.app.Activity
import android.app.DatePickerDialog
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

private val scheduleBackground = Color(0xFF080A0B)
private val scheduleText = Color(0xFFF6F7F8)
private val scheduleSecondary = Color(0xFFDCE8EB)
private val scheduleMint = Color(0xFF40F4DB)
private val schedulePale = Color(0xFFBCEDE8)
private val scheduleBorder = Color(0xFF303538)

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
    val context = LocalContext.current
    var menu by rememberSaveable { mutableStateOf(false) }
    val date = state.date.toString()
    val refresh = { onDate(state.date) }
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
    val planned = entries.count { it.status == "Planned" }
    val firstPlanned = entries.indexOfFirst { it.status == "Planned" }

    DisposableEffect(context) {
        val controller = (context as? Activity)?.window?.let {
            WindowCompat.getInsetsController(it, it.decorView)
        }
        val lightStatus = controller?.isAppearanceLightStatusBars
        val lightNavigation = controller?.isAppearanceLightNavigationBars
        controller?.isAppearanceLightStatusBars = false
        controller?.isAppearanceLightNavigationBars = false
        onDispose {
            lightStatus?.let { controller.isAppearanceLightStatusBars = it }
            lightNavigation?.let { controller.isAppearanceLightNavigationBars = it }
        }
    }

    PaideuoTheme(forceDark = true) {
        PullToRefreshBox(
            isRefreshing = state.loading,
            onRefresh = refresh,
            modifier = Modifier.fillMaxSize().background(scheduleBackground).safeDrawingPadding(),
        ) {
            LazyColumn(
                Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 24.dp),
            ) {
                item {
                    Row(
                        Modifier.fillMaxWidth().padding(start = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        ScheduleGlyph("brand", scheduleMint, Modifier.size(24.dp))
                        Text("Paideuo", Modifier.weight(1f), color = scheduleText,
                            fontSize = 19.sp, lineHeight = 23.sp, fontWeight = FontWeight.Bold)
                        Box {
                            IconButton(onClick = { menu = true }, modifier = Modifier.size(56.dp)) {
                                Icon(painterResource(R.drawable.ic_more), "Schedule options", tint = schedulePale)
                            }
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
                    Text("Schedule", Modifier.padding(start = 7.dp, top = 1.dp).semantics { heading() },
                        color = scheduleText, fontSize = 30.sp, lineHeight = 36.sp, fontWeight = FontWeight.Bold)
                    FlowRow(
                        Modifier.fillMaxWidth().padding(start = 8.dp, end = 2.dp, bottom = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalArrangement = Arrangement.Center,
                        itemVerticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            Modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(6.dp)).clickable(
                                onClickLabel = "Change schedule date",
                            ) {
                                DatePickerDialog(context, { _, year, month, day ->
                                    onDate(LocalDate.of(year, month + 1, day))
                                }, state.date.year, state.date.monthValue - 1, state.date.dayOfMonth).show()
                            }.padding(end = 6.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            Text(state.date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)),
                                color = Color(0xFF89EEE3), fontSize = 15.sp, lineHeight = 19.sp, fontWeight = FontWeight.SemiBold)
                        }
                        SchedulePill("${if (unfinished == null) 0 else 1} open · $planned planned", summary = true)
                    }
                }
                if (unfinished != null) {
                    item {
                        OpenWorkoutCard(
                            unfinished,
                            showDate = unfinished.scheduledDate != date,
                            onResume = { onWorkout(unfinished.scheduledDate, unfinished.sessionId, true) },
                        )
                    }
                }
                if (state.error || !state.loading && entries.isEmpty() && unfinished == null) {
                    item {
                        val message = when {
                            state.error && state.workouts.isEmpty() -> "Could not load the schedule."
                            state.error -> "Showing saved workouts. Refresh failed."
                            else -> "No workouts scheduled."
                        }
                        Text(message, Modifier.padding(horizontal = 7.dp, vertical = 12.dp), color = scheduleSecondary)
                    }
                }
                if (entries.isNotEmpty()) {
                    item {
                        Text("Up next", Modifier.padding(start = 7.dp, top = 20.dp, bottom = 14.dp)
                            .semantics { heading() }, color = scheduleText, fontSize = 21.sp,
                            lineHeight = 26.sp, fontWeight = FontWeight.Bold)
                    }
                }
                itemsIndexed(entries, key = { _, entry -> entry.id }) { index, entry ->
                    TimelineWorkout(
                        entry, index == 0, index == entries.lastIndex, index == firstPlanned,
                        onClick = { onWorkout(entry.date, entry.id, false) },
                    )
                }
            }
        }
    }
}

@Composable
private fun OpenWorkoutCard(execution: WorkoutExecution, showDate: Boolean, onResume: () -> Unit) {
    val snapshot = remember(execution.prescriptionJson) { execution.prescription }
    val progress = remember(execution.progressJson) { execution.progress }
    val targetSets = snapshot.components.sumOf { if (it.isStrength) it.setTarget ?: 0 else 0 }
    val completedSets = progress.components.values.sumOf { it.sets.size }
    val shape = RoundedCornerShape(13.dp)
    Column(
        Modifier.fillMaxWidth().clip(shape)
            .background(Brush.linearGradient(listOf(Color(0xFF0B3233), Color(0xFF071516))))
            .border(1.dp, Color(0xFF245653), shape).padding(9.dp),
    ) {
        Row(
            Modifier.padding(start = 7.dp, top = 3.dp, bottom = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            ScheduleGlyph("play", scheduleBackground, Modifier.size(18.dp)
                .background(scheduleMint, RoundedCornerShape(50)).padding(4.dp))
            Text(if (progress.reviewing) "Ready for review" else if (execution.state == ExecutionState.paused)
                "Paused" else "In progress", color = scheduleMint, fontSize = 16.sp, lineHeight = 20.sp, fontWeight = FontWeight.Bold)
        }
        val panelShape = RoundedCornerShape(11.dp)
        Column(
            Modifier.fillMaxWidth().clip(panelShape)
                .background(Brush.verticalGradient(listOf(Color(0xFF0D494A), Color(0xFF082526))))
                .scheduleWave().border(1.dp, Color(0xFF197775).copy(alpha = 0.6f), panelShape)
                .padding(horizontal = 10.dp, vertical = 12.dp),
        ) {
            Row(
                Modifier.padding(horizontal = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                WorkoutTile(snapshot.sessionType.value, active = true)
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(snapshot.title, color = scheduleText, fontSize = 20.sp, lineHeight = 24.sp,
                        fontWeight = FontWeight.Bold)
                    WorkoutMetadata(snapshot.sessionType.value,
                        workoutDuration(snapshot.plannedDurationMin, snapshot.plannedDurationMax))
                    if (showDate) {
                        Text(LocalDate.parse(execution.scheduledDate)
                            .format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)),
                            color = schedulePale, fontSize = 12.sp, lineHeight = 16.sp)
                    }
                }
            }
            if (targetSets > 0) {
                val loggedTargetSets = snapshot.components.withIndex().sumOf { (index, component) ->
                    if (component.isStrength && component.setTarget != null) {
                        progress.component(index).sets.size
                    } else 0
                }
                Text("$loggedTargetSets of $targetSets sets completed", Modifier.padding(start = 4.dp, top = 16.dp),
                    color = scheduleSecondary, fontSize = 13.sp, lineHeight = 18.sp)
                LinearProgressIndicator(
                    progress = { (loggedTargetSets.toFloat() / targetSets).coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, top = 7.dp).height(9.dp)
                        .clip(RoundedCornerShape(50)),
                    color = scheduleMint,
                    trackColor = Color(0xFF344F51),
                    gapSize = 0.dp,
                    drawStopIndicator = {},
                )
            } else if (completedSets > 0) {
                Text(if (completedSets == 1) "1 set completed" else "$completedSets sets completed",
                    Modifier.padding(start = 4.dp, top = 16.dp), color = scheduleSecondary, fontSize = 13.sp, lineHeight = 18.sp)
            }
            Button(
                onClick = onResume,
                modifier = Modifier.fillMaxWidth().padding(top = 16.dp).heightIn(min = 44.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF2DE3CC), contentColor = scheduleBackground),
                shape = RoundedCornerShape(12.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ScheduleGlyph("play", scheduleBackground, Modifier.size(17.dp))
                    Text(if (progress.reviewing) "Review workout" else "Resume workout",
                        fontSize = 16.sp, lineHeight = 20.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@Composable
private fun TimelineWorkout(
    entry: ScheduleEntry, first: Boolean, last: Boolean, highlighted: Boolean, onClick: () -> Unit,
) {
    Box(
        Modifier.fillMaxWidth().drawBehind {
            val x = 10.dp.toPx()
            val gap = 9.dp.toPx()
            val middle = (size.height - gap) / 2f
            drawLine(scheduleBorder, Offset(x, if (first) middle else 0f),
                Offset(x, if (last) middle else size.height), 1.5.dp.toPx())
            val center = Offset(x, middle)
            drawCircle(if (highlighted) scheduleMint else Color(0xFF656B6F), 6.dp.toPx(), center)
            drawCircle(scheduleBackground, 4.dp.toPx(), center)
            if (highlighted) drawCircle(scheduleMint, 2.dp.toPx(), center)
        }.padding(start = 26.dp, bottom = 9.dp),
    ) {
        Surface(
            onClick = onClick,
            modifier = Modifier.fillMaxWidth().heightIn(min = 59.dp).semantics {
                entry.sessionLabel?.let { stateDescription = it }
            },
            shape = RoundedCornerShape(10.dp),
            color = Color(0xFF131719),
            border = BorderStroke(1.dp, scheduleBorder),
        ) {
            Row(
                Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                WorkoutTile(entry.type)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(entry.title, color = scheduleText, fontSize = 16.sp, lineHeight = 19.sp,
                        fontWeight = FontWeight.SemiBold)
                    WorkoutMetadata(entry.type, entry.duration)
                    if (entry.status != "Planned") {
                        Text(entry.status, color = schedulePale, fontSize = 12.sp, lineHeight = 16.sp)
                    }
                }
                if (entry.status == "Planned") SchedulePill(entry.status)
            }
        }
    }
}

@Composable
private fun WorkoutMetadata(type: String?, duration: String?) {
    if (type == null && duration == null) return
    FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        type?.let { Text(it.titleLabel(), color = scheduleSecondary, fontSize = 12.sp, lineHeight = 16.sp) }
        if (duration != null) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                if (type != null) Text("·", color = schedulePale, fontSize = 12.sp, lineHeight = 16.sp)
                ScheduleGlyph("clock", scheduleSecondary, Modifier.size(12.dp))
                Text(duration, color = scheduleSecondary, fontSize = 12.sp, lineHeight = 16.sp)
            }
        }
    }
}

@Composable
private fun WorkoutTile(type: String?, active: Boolean = false) {
    Box(
        Modifier.size(if (active) 41.dp else 38.dp).background(
            if (active) Color(0xFF135655) else Color(0xFF213434), RoundedCornerShape(10.dp),
        ),
        contentAlignment = Alignment.Center,
    ) {
        ScheduleGlyph(type, if (type == "strength") scheduleMint else schedulePale, Modifier.size(24.dp))
    }
}

@Composable
private fun SchedulePill(label: String, summary: Boolean = false) {
    val shape = RoundedCornerShape(50)
    val modifier = if (summary) Modifier.border(1.dp, scheduleBorder, shape) else Modifier
    Text(label, modifier.background(if (summary) Color(0xFF1A1E20) else Color(0xFF203232), shape)
        .padding(horizontal = 10.dp, vertical = 4.dp), color = schedulePale, fontSize = 12.sp, lineHeight = 15.sp)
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
