package cloud.cyborgdev.paideuo

import kotlinx.serialization.Serializable

@Serializable
data class V2TrainingContext(val date: String, val unactivated: Boolean, val workouts: List<V2TrainingDay>, val restDays: List<V2RestDay> = emptyList())

@Serializable
data class V2RestDay(val date: String, val day: Int, val dayCount: Int, val cycleName: String, val protectedRest: Boolean = false, val recovery: RecoveryAssignment? = null)

// Missing on older servers is unknown, not explicitly unassigned.
@Serializable
data class RecoveryAssignment(
    val state: String,
    val occurrenceKey: String? = null,
    val snapshotHash: String? = null,
    val title: String? = null,
) {
    internal fun valid(): Boolean = when (state) {
        "unassigned" -> occurrenceKey == null && snapshotHash == null && title == null
        "assigned" -> occurrenceKey?.matches(RecoveryDigest) == true &&
            snapshotHash?.matches(RecoveryDigest) == true && !title.isNullOrBlank()
        else -> false
    }
}

private val RecoveryDigest = Regex("^[a-f0-9]{64}$")

@Serializable
data class RecoveryActivity(
    val componentKey: String,
    val title: String,
    val durationMinutes: Int? = null,
    val instructions: String? = null,
)

@Serializable
data class RecoveryProtocolReference(val key: String, val version: Int, val contentHash: String)

@Serializable
data class RecoverySnapshot(
    val schemaVersion: Int,
    val occurrenceKey: String,
    val snapshotHash: String,
    val date: String,
    val title: String,
    val purpose: String,
    val activities: List<RecoveryActivity>,
    val assessments: List<String>,
    val programId: String? = null,
    val cycleKey: String? = null,
    val day: Int? = null,
    val timezone: String? = null,
    val kind: String? = null,
    val protectedRest: Boolean? = null,
    val protocol: RecoveryProtocolReference? = null,
) {
    internal fun matches(assignment: RecoveryAssignment, expectedDate: String): Boolean =
        schemaVersion == 1 && assignment.valid() && assignment.state == "assigned" &&
            occurrenceKey == assignment.occurrenceKey && snapshotHash == assignment.snapshotHash &&
            title == assignment.title && date == expectedDate && activities.isNotEmpty() &&
            activities.map { it.componentKey }.distinct().size == activities.size &&
            activities.all { it.componentKey.isNotBlank() && it.title.isNotBlank() }

    internal fun evidenceValid(): Boolean =
        matches(RecoveryAssignment("assigned", occurrenceKey, snapshotHash, title), date) &&
            !programId.isNullOrBlank() && !cycleKey.isNullOrBlank() && (day ?: 0) > 0 &&
            !timezone.isNullOrBlank() && kind in listOf("rest", "mixed") && protectedRest != null &&
            protocol?.let { it.key.isNotBlank() && it.version > 0 && it.contentHash.matches(RecoveryDigest) } == true &&
            activities.size in 1..100 && activities.all {
                it.componentKey.matches(Regex("recovery:[a-f0-9]{64}")) &&
                    (it.durationMinutes == null || it.durationMinutes in 1..1440)
            }
}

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
