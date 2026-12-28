package cloud.cyborgdev.paideuo

import java.time.LocalDate
import kotlinx.serialization.Serializable

data class ScheduleDayPreview(val day: ScheduleDay, val cards: List<ScheduleOverviewCard>)

// Deliberately a presentation projection. No prescription JSON, seal, or
// download binding is synthesized from this response.
@Serializable
data class ScheduleOverviewCard(
    val id: String,
    val revision: String,
    val scheduledDate: String,
    val programId: String?,
    val status: String,
    val title: String,
    val sessionType: String,
    val plannedDurationMin: Long?,
    val plannedDurationMax: Long?,
    val cycleKey: String?,
    val tracks: List<ScheduleOverviewTrack>,
    val trainingPeriod: String? = null,
    val optional: Boolean? = null,
) {
    internal fun entry() = ScheduleEntry(
        id, scheduledDate, title, sessionType,
        workoutDuration(plannedDurationMin, plannedDurationMax), status.titleLabel(),
        trainingPeriod = trainingPeriod, optional = optional,
    )
}

@Serializable
data class ScheduleOverviewTrack(val name: String)

@Serializable
data class ScheduleOverviewCycle(
    val programId: String,
    val cycleKey: String,
    val cycleName: String,
    val dayCount: Int,
    val days: List<ScheduleOverviewCycleDay>,
)

@Serializable
data class ScheduleOverviewCycleDay(
    val date: String,
    val day: Int,
    val recovery: RecoveryAssignment? = null,
)

@Serializable
data class ScheduleOverviewResponse(
    val start: String,
    val end: String,
    val sessions: List<ScheduleOverviewCard>,
    val cycles: List<ScheduleOverviewCycle>,
    val restDays: List<V2RestDay>,
    val unactivated: Boolean,
) {
    internal fun validate(startDate: String, endDate: String): ScheduleOverviewResponse {
        require(start == startDate && end == endDate)
        require(sessions.all { it.scheduledDate in start..end && it.status in setOf("planned", "completed", "skipped", "rest") })
        require(sessions.map { it.id }.distinct().size == sessions.size)
        require(restDays.all { it.recovery?.valid() != false })
        require(cycles.all { cycle -> cycle.days.all { it.recovery?.valid() != false } })
        require(restDays.all { it.date in start..end } && restDays.map { it.date }.distinct().size == restDays.size)
        return this
    }

    internal fun recoveryAssignments(date: String): List<RecoveryAssignment> {
        val assignments = (cycles.flatMap { it.days }.filter { it.date == date }.mapNotNull { it.recovery } +
            restDays.filter { it.date == date }.mapNotNull { it.recovery })
            .filter { it.state == "assigned" }.distinct()
        require(assignments.map { it.occurrenceKey }.distinct().size == assignments.size)
        return assignments
    }

    internal fun day(date: String) = sessions.filter { it.scheduledDate == date }
        .sortedBy { TrainingPeriod.rank(it.status == "rest" || it.sessionType == "rest", it.trainingPeriod, it.title) }

    internal fun upcoming(date: String): List<ScheduleEntry> {
        val limit = LocalDate.parse(date).plusDays(6).toString()
        return sessions.filter { it.scheduledDate > date && it.scheduledDate <= limit && it.status in setOf("planned", "rest") }
            .map { it.entry() }.sortedWith(scheduleEntryOrder)
    }

    internal fun context(date: String): V2TrainingContext {
        val workouts = day(date).mapNotNull { card ->
            val cycle = cycles.singleOrNull { it.programId == card.programId && it.cycleKey == card.cycleKey }
                ?: return@mapNotNull null
            val cycleDay = cycle.days.singleOrNull { it.date == date } ?: return@mapNotNull null
            V2TrainingDay(card.id, cycleDay.day, cycle.dayCount, cycle.cycleName, card.tracks.map { it.name })
        }
        return V2TrainingContext(date, unactivated, workouts, restDays)
    }

    internal fun matchesDay(date: String, workouts: List<CachedWorkout>): Boolean =
        day(date).map { Triple(it.id, it.revision, it.status) }.toSet() ==
            workouts.map { Triple(it.sessionId, it.revision, it.status) }.toSet()
}
