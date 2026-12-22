package cloud.cyborgdev.paideuo

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.serialization.Serializable

@Serializable
data class V2TrainingContext(val date: String, val unactivated: Boolean, val workouts: List<V2TrainingDay>)

@Serializable
data class V2TrainingDay(val sessionId: String, val day: Int, val dayCount: Int, val cycleName: String, val tracks: List<String>)

internal sealed interface NativeTodayState {
    val sessionId: String?
    data class Planned(val workout: CachedWorkout) : NativeTodayState {
        override val sessionId = workout.sessionId
    }
    data class InProgress(val execution: WorkoutExecution) : NativeTodayState {
        override val sessionId = execution.sessionId
    }
    data class Completion(val execution: WorkoutExecution) : NativeTodayState {
        override val sessionId = execution.sessionId
    }
    data object Unactivated : NativeTodayState {
        override val sessionId: String? = null
    }
}

internal fun nativeTodayState(
    schedule: ScheduleState, summary: TodaySummary, executions: List<WorkoutExecution>, isToday: Boolean,
): NativeTodayState? {
    // Never suppress another open workout or turn a rest/unknown date into unactivated.
    summary.openWorkout?.let {
        return if (it.isV2Runtime && schedule.offline) NativeTodayState.InProgress(it) else null
    }
    val local = executions.filter { it.isV2Runtime && it.scheduledDate == schedule.date.toString() }
    local.firstOrNull { it.state == ExecutionState.finished }?.let { return NativeTodayState.Completion(it) }
    summary.featured?.let { entry ->
        return schedule.workouts.firstOrNull { it.sessionId == entry.id && it.sessionId.startsWith("v2-runtime:") }
            ?.let { NativeTodayState.Planned(it) }
    }
    local.firstOrNull { it.state == ExecutionState.synced }?.let { return NativeTodayState.Completion(it) }
    return NativeTodayState.Unactivated.takeIf {
        isToday && !schedule.loading && !schedule.unavailable && !summary.restOnly &&
            schedule.nativeContext?.let { it.date == schedule.date.toString() && it.unactivated } == true
    }
}

@Composable
private fun NativePanel(title: String, content: @Composable ColumnScope.() -> Unit) {
    // V2 responsive frames use unbordered 12 dp panels, distinct from legacy highlighted cards.
    PaideuoPanel(bordered = false, decoration = Modifier.background(Color(0xFF15262E))) {
        Text(title, style = MaterialTheme.typography.titleMedium.copy(fontSize = 16.sp))
        content()
    }
}

@Composable
private fun Detail(value: String) {
    Text(value, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
internal fun NativeTodayScreen(
    native: NativeTodayState,
    schedule: ScheduleState,
    action: ExecutionActionState,
    header: @Composable () -> Unit,
    onStart: (CachedWorkout) -> Unit,
    onSync: (WorkoutExecution) -> Unit,
    onOpen: (String, String, Boolean) -> Unit,
    onRefresh: () -> Unit,
    remaining: @Composable ColumnScope.() -> Unit,
) {
    val busy = action.busy || schedule.loading
    val date = when (native) {
        is NativeTodayState.InProgress -> LocalDate.parse(native.execution.scheduledDate)
        else -> schedule.date
    }
    val pending = (native as? NativeTodayState.Completion)?.execution?.state == ExecutionState.finished
    val (status, title) = when (native) {
        is NativeTodayState.Planned -> (if (schedule.offline) "Offline" else if (native.workout.canStartFromCache()) "Active" else "Not downloaded") to
            (if (schedule.date == LocalDate.now()) "Today's training" else "Scheduled training")
        is NativeTodayState.InProgress -> "Offline" to "Continue training"
        is NativeTodayState.Completion -> if (pending) "Pending sync" to "Workout finished" else "Synced" to "Workout finished"
        NativeTodayState.Unactivated -> "Not activated" to "No training available"
    }
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)
        .safeDrawingPadding().padding(horizontal = 20.dp)) {
        PaideuoScreen(
            header = header,
            contentSpacing = 12.dp,
            footer = {
                when (native) {
                    is NativeTodayState.Planned -> {
                        val ready = native.workout.canStartFromCache()
                        if (ready) WorkoutPrimaryButton("Start workout", !busy, PaideuoIcon.Forward) { onStart(native.workout) }
                        else WorkoutSecondaryButton("Refresh training", !busy && !schedule.offline, onClick = onRefresh)
                    }
                    is NativeTodayState.InProgress -> WorkoutPrimaryButton(
                        "Continue workout", !action.busy, PaideuoIcon.Forward,
                    ) { onOpen(native.execution.scheduledDate, native.execution.sessionId, true) }
                    is NativeTodayState.Completion -> if (pending) {
                        WorkoutPrimaryButton(if (action.busy) "Syncing…" else "Retry synchronization", !busy && !schedule.offline) {
                            onSync(native.execution)
                        }
                    } else WorkoutPrimaryButton("View results", !action.busy) {
                        onOpen(native.execution.scheduledDate, native.execution.sessionId, true)
                    }
                    NativeTodayState.Unactivated -> WorkoutSecondaryButton("Refresh training", !busy, onClick = onRefresh)
                }
            },
        ) {
            PaideuoTitle(title, status, date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)),
                titleStyle = MaterialTheme.typography.headlineSmall.copy(fontSize = 24.sp))
            when (native) {
                is NativeTodayState.Planned -> {
                    val workout = native.workout
                    val binding = remember(workout.v2BindingJson) { runCatching { workout.downloadedV2Binding() }.getOrNull() }
                    val context = schedule.nativeContext?.workouts?.singleOrNull { it.sessionId == workout.sessionId }
                    val prescription = workout.prescriptionOrNull()
                    NativePanel(if (context != null) "DAY ${context.day} OF ${context.dayCount}" else "PUBLISHED WORKOUT") {
                        Detail(listOfNotNull(workout.title, workoutDuration(workout.durationMin, workout.durationMax)).joinToString(" · "))
                        val tracks = context?.tracks ?: binding?.published?.members?.map { it.trackKey }?.distinct().orEmpty()
                        if (tracks.isNotEmpty()) Detail("Track: " + tracks.joinToString(", "))
                        context?.let { Detail("Microcycle: ${it.cycleName}") }
                        val versions = binding?.published?.members?.map { "v${it.prescriptionVersion}" }?.distinct().orEmpty()
                        if (versions.isNotEmpty()) Detail("Prescription: Published " + versions.joinToString(", "))
                    }
                    NativePanel("SESSION OVERVIEW") {
                        prescription?.components?.forEach { component ->
                            Detail(listOf(component.name, component.summary(compact = true)).filter { it.isNotBlank() }.joinToString(" · "))
                        }
                        WorkoutSecondaryButton("Review prescription") { onOpen(workout.date, workout.sessionId, false) }
                    }
                    NativePanel("TRAINING AUTHORITY") {
                        if (binding != null) {
                            Detail("Selected publication · Native execution")
                            Detail("Completion will sync to the original seal.")
                        } else Detail("Connect and refresh to download authorized training.")
                    }
                }
                NativeTodayState.Unactivated -> {
                    NativePanel("NO ACTIVE V2 PROGRAM") {
                        Detail("Your program is saved on the web.")
                        Detail("Publish and activate a compatible program to make native workouts available here.")
                    }
                    NativePanel("WHAT YOU CAN DO") {
                        Detail("Check-in and nutrition remain available.")
                        Detail("Earlier completed training remains visible.")
                    }
                    NativePanel("SYNC STATUS") {
                        Detail("Last refresh completed.")
                        Detail("No native workout has execution permission.")
                    }
                }
                is NativeTodayState.InProgress -> {
                    val execution = native.execution
                    val prescription = execution.prescription
                    val progress = execution.progress
                    NativePanel("OFFLINE MODE") {
                        Detail("You can finish this cached workout.")
                        Detail("The local journal retains your result.")
                        Detail("Sync automatically when a connection returns.")
                    }
                    NativePanel("IN PROGRESS") {
                        Detail("${prescription.title} · ${execution.elapsedMs / 60_000} min recorded")
                        progress.selected?.takeIf { it in prescription.components.indices }?.let {
                            Detail("Component ${it + 1} of ${prescription.components.size}")
                        }
                        val target = prescription.components.sumOf { if (it.isStrength) it.setTarget ?: 0 else 0 }
                        val recorded = progress.components.values.sumOf { it.sets.size }
                        if (target > 0) Detail("Recorded sets: $recorded of $target")
                    }
                    NativePanel("IMPORTANT") { Detail("Complete the selected sealed execution. Do not create a replacement workout.") }
                }
                is NativeTodayState.Completion -> {
                    val execution = native.execution
                    NativePanel(if (pending) "COMPLETED LOCALLY" else "COMPLETED") {
                        Detail("${execution.prescription.title} · ${execution.elapsedMs / 60_000} min")
                        execution.progress.sessionRpe?.let { Detail("Session RPE: ${it.targetNumber()}") }
                        Detail(if (pending) "Saved to this device · not yet on server" else "Accepted by server")
                        WorkoutSecondaryButton("View results") { onOpen(execution.scheduledDate, execution.sessionId, true) }
                    }
                    NativePanel("SYNCHRONIZATION") {
                        if (pending) {
                            Detail("1 completion awaiting receipt.")
                            Detail("Retry uses the same operation and attempt IDs.")
                            Detail("The app will not duplicate accepted results.")
                        } else {
                            execution.progress.v2ReceiptId?.let { Detail("Accepted receipt · $it") }
                            execution.progress.v2AcknowledgedAtMs?.let {
                                Detail("Last sync · " + java.time.Instant.ofEpochMilli(it).atZone(java.time.ZoneId.systemDefault())
                                    .format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT)))
                            }
                        }
                    }
                    if (pending) NativePanel("WHEN SYNCED") { Detail("Marked done only after durable acknowledgement.") }
                }
            }
            action.error?.takeIf { action.sessionId == native.sessionId }?.let {
                Text(it, color = MaterialTheme.colorScheme.error)
            }
            remaining()
        }
    }
}
