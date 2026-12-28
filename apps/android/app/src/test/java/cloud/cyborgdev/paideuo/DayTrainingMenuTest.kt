package cloud.cyborgdev.paideuo

import java.time.LocalDate
import org.junit.Assert.*
import org.junit.Test

class DayTrainingMenuTest {
    private val date = LocalDate.parse("2026-12-08")
    private fun workout(id: String, period: String?, optional: Boolean = false, status: String = "planned",
                        min: Long = 15, max: Long = min, day: LocalDate = date): CachedWorkout {
        val periodJson = period?.let { ",\"trainingPeriod\":\"$it\"" }.orEmpty()
        return CachedWorkout("origin", "owner", day.toString(), id, 0, id, status, min, max, "", "",
            """{"title":"$id","sessionType":"strength","description":"","notes":"","plannedDurationMin":$min,"plannedDurationMax":$max,"plannedIntensity":null,"optional":$optional,"components":[{"name":"Pull up","instructions":"","durationMin":5}]$periodJson}""",
            "rev")
    }
    private fun attempt(w: CachedWorkout, state: ExecutionState) = WorkoutExecution(
        "local-${w.sessionId}", w.origin, w.ownerId, w.sessionId, w.date, checkNotNull(w.prescriptionJson), "rev", state = state,
    )

    @Test fun dayGroupsAllSessionsByExplicitPeriodAndCountsLocalCompletionOnce() {
        val first = workout("Activation", "am", status = "completed")
        val second = workout("Climbing", "am", min = 75, max = 90)
        val third = workout("Mobility", "pm", optional = true, min = 20)
        val flexible = workout("Other", null, optional = true)
        val pending = attempt(second, ExecutionState.finished)
        val plan = ScheduleState(date = date, workouts = listOf(first, second, third, flexible))
            .dayTrainingPlan(null, listOf(pending))
        assertEquals(listOf(TrainingPeriod.Morning, TrainingPeriod.Evening, TrainingPeriod.Flexible), plan.groups.map { it.period })
        assertEquals(4, plan.sessions.size)
        assertEquals(2, plan.requiredDone)
        assertEquals("90–105 min", dayDuration(plan.required))
        assertEquals("Climbing", plan.featured?.entry?.id)
        assertTrue(plan.copyText(date).contains("Mobility"))
        assertTrue(plan.copyText(date).contains("FLEXIBLE"))
    }

    @Test fun mainWorkoutStaysExpandedBeforeAndAfterActivation() {
        val activation = workout("Activation", "am")
        val main = workout("Limit bouldering", "am", min = 75, max = 90)
        val optional = workout("Mobility", "pm", optional = true, min = 120)
        val before = ScheduleState(date = date, workouts = listOf(activation, main, optional)).dayTrainingPlan(null, emptyList())
        assertEquals(listOf("Activation", "Limit bouldering"), before.groups.first().sessions.map { it.entry.id })
        assertEquals("Limit bouldering", before.featured?.entry?.id)
        assertEquals("Planned", before.featuredStatus(checkNotNull(before.featured)))
        val after = ScheduleState(date = date, workouts = listOf(activation.copy(status = "completed"), main, optional))
            .dayTrainingPlan(null, emptyList())
        assertEquals("Limit bouldering", after.featured?.entry?.id)
        assertEquals("Up next", after.featuredStatus(checkNotNull(after.featured)))
    }

    @Test fun expandedSessionDoesNotSkipEarlierRequiredPeriod() {
        val morning = workout("Morning", "am", min = 15)
        val evening = workout("Evening", "pm", min = 90)
        val plan = ScheduleState(date = date, workouts = listOf(morning, evening)).dayTrainingPlan(null, emptyList())
        assertEquals("Morning", plan.featured?.entry?.id)
        assertEquals("Day 02 of 09", dayCycleLabel(2, 9))
    }

    @Test fun aSinglePeriodNeverNeedsAMPMHeadingAndOffDateExecutionIsExcluded() {
        val first = workout("Activation", "am")
        val second = workout("Climbing", "am")
        val earlier = attempt(workout("Earlier", "pm", day = date.minusDays(1)), ExecutionState.active)
        val plan = ScheduleState(date = date, workouts = listOf(first, second)).dayTrainingPlan(earlier, listOf(earlier))
        assertFalse(plan.grouped)
        assertEquals(listOf("Activation", "Climbing"), plan.sessions.map { it.entry.id })
        assertFalse(plan.copyText(date).contains("MORNING"))
    }

    @Test fun cachedAndLocalIdentityAreMergedAndLocalOnlyPendingRemainsVisible() {
        val first = workout("Activation", "am")
        val second = workout("Climbing", "pm")
        val running = attempt(first, ExecutionState.active)
        val pending = attempt(second, ExecutionState.finished)
        val plan = ScheduleState(date = date, workouts = listOf(first), offline = true).dayTrainingPlan(running, listOf(running, pending))
        assertEquals(2, plan.sessions.size)
        assertEquals("Activation", plan.featured?.entry?.id)
        assertEquals(1, plan.requiredDone)
    }

    @Test fun middayAndConservativeTitleFallbackOrderCachedWorkouts() {
        val pm = workout("PM · Bike", null)
        val midday = workout("Midday · Mobility", null)
        val am = workout("AM · Strength", null)
        val explicit = workout("AM · Explicit midday", "midday")
        val mixed = workout("AM · Activation / PM · Strength", null)
        val state = ScheduleState(date = date, workouts = listOf(pm, midday, am, explicit, mixed))
        val summary = state.todaySummary(null, emptyList())
        assertEquals(am.sessionId, summary.featured?.id)
        assertEquals(listOf(midday.sessionId, explicit.sessionId, pm.sessionId, mixed.sessionId), summary.upcoming.map { it.id })
        val plan = state.dayTrainingPlan(null, emptyList())
        assertEquals(listOf(TrainingPeriod.Morning, TrainingPeriod.Midday, TrainingPeriod.Evening, TrainingPeriod.Flexible), plan.groups.map { it.period })
        assertEquals(listOf(midday.sessionId, explicit.sessionId), plan.groups[1].sessions.map { it.entry.id })
    }
}
