package cloud.cyborgdev.paideuo

import kotlinx.serialization.Serializable

@Serializable
data class V2TrainingContext(val date: String, val unactivated: Boolean, val workouts: List<V2TrainingDay>, val restDays: List<V2RestDay> = emptyList())

@Serializable
data class V2RestDay(val date: String, val day: Int, val dayCount: Int, val cycleName: String, val protectedRest: Boolean = false)

internal const val NATIVE_REST_MENU = "native-rest-menu"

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
        return if (it.isV2Runtime) NativeTodayState.InProgress(it) else null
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
            summary.history.isEmpty() && summary.recovery.isEmpty() && summary.upcoming.isEmpty() &&
            schedule.nativeContext?.let { it.date == schedule.date.toString() && it.unactivated } == true
    }
}
