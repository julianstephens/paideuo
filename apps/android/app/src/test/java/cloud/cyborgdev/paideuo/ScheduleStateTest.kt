package cloud.cyborgdev.paideuo

import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ScheduleStateTest {
    private val rest = CachedWorkout(
        origin = "https://paideuo.example", ownerId = "owner", date = "2026-12-09",
        sessionId = "rest", position = 0, title = "Recovery", status = "rest",
        durationMin = null, durationMax = null, description = "", notes = "",
    )

    @Test
    fun usesCachedRestStatusEvenWithoutPrescriptionDetails() {
        assertTrue(ScheduleState(workouts = listOf(rest), error = true).isPrescribedRestDay)
    }

    @Test
    fun blankAndMixedDaysKeepTheSchedule() {
        val workout = rest.copy(sessionId = "workout", title = "Rest Day", status = "planned")
        assertFalse(ScheduleState().isPrescribedRestDay)
        assertFalse(ScheduleState(workouts = listOf(rest, workout)).isPrescribedRestDay)
    }
    @Test
    fun workoutSummariesSeparatePlannedHistoryAndPrescribedRecovery() {
        val planned = (1..6).map { rest.copy(sessionId = "planned-$it", status = "planned", position = it) }
        val history = listOf(
            rest.copy(sessionId = "completed", status = "completed"),
            rest.copy(sessionId = "skipped", status = "skipped"),
        )
        val date = LocalDate.parse(rest.date)
        val state = ScheduleState(date = date, workouts = planned + history + rest)
        val featured = state.todaySummary(null, emptyList())
        assertEquals(planned.first().sessionId, featured.featured?.id)
        assertEquals(planned.drop(1).map { it.sessionId }, featured.upcoming.map { it.id })
        assertEquals(history.map { it.sessionId }, featured.history.map { it.id })
        assertEquals(listOf(rest.sessionId), featured.recovery.map { it.id })
        assertFalse(featured.restOnly)

        val execution = openWorkout(planned[1].sessionId, date)
        val running = state.todaySummary(execution, listOf(execution))
        assertEquals(execution, running.openWorkout)
        assertNull(running.featured)
        assertEquals(planned.filterNot { it.sessionId == execution.sessionId }.map { it.sessionId },
            running.upcoming.map { it.id })
    }

    @Test
    fun restOnlyDayKeepsAnOffDatePausedWorkoutAvailable() {
        val date = LocalDate.parse(rest.date)
        val paused = openWorkout("earlier", date.minusDays(2)).copy(state = ExecutionState.paused)
        val state = ScheduleState(date = date, workouts = listOf(rest), error = true)
        val summary = state.todaySummary(paused, emptyList())
        assertTrue(summary.restOnly)
        assertEquals(paused, summary.openWorkout)
        assertTrue(summary.upcoming.isEmpty())

        assertFalse(state.copy(workouts = emptyList()).todaySummary(paused, emptyList()).restOnly)
        assertFalse(state.todaySummary(paused.copy(scheduledDate = rest.date), emptyList()).restOnly)
    }

    @Test
    fun changingDatesDoesNotResolveTheHeaderToAnEmptyScheduleWhileLoading() {
        val workout = rest.copy(sessionId = "workout", status = "planned")
        assertEquals("Training day", ScheduleState(workouts = listOf(workout)).todaySummary(null, emptyList()).dayLabel)
        assertNull(ScheduleState(loading = true).todaySummary(null, emptyList()).dayLabel)
        assertEquals("Rest day", ScheduleState(workouts = listOf(rest)).todaySummary(null, emptyList()).dayLabel)
        assertEquals("Training schedule", ScheduleState().todaySummary(null, emptyList()).dayLabel)
    }

    @Test
    fun offlineNoticeIsInformationalAndRetainsSavedWorkouts() {
        val state = ScheduleState(workouts = listOf(rest), offline = true)
        assertFalse(state.error)
        assertTrue(state.unavailable)
        assertEquals("Offline mode · Showing saved schedule.", state.notice)
        assertTrue(state.isPrescribedRestDay)
    }

    @Test
    fun offlineWithoutCacheDoesNotClaimAnEmptyLiveSchedule() {
        val state = ScheduleState(offline = true)
        assertTrue(state.unavailable)
        assertFalse(state.error)
        assertEquals("Offline mode · No saved workouts for this date. Connect to refresh your schedule.", state.notice)
    }

    @Test
    fun genuineRefreshFailuresAndSuccessfulLoadsRemainDistinct() {
        assertEquals("Showing saved schedule. Refresh failed.", ScheduleState(workouts = listOf(rest), error = true).notice)
        assertEquals("Could not load the schedule.", ScheduleState(error = true).notice)
        assertNull(ScheduleState().notice)
        assertFalse(ScheduleState().unavailable)
    }

    private fun openWorkout(sessionId: String, date: LocalDate) = WorkoutExecution(
        "local-$sessionId", rest.origin, rest.ownerId, sessionId, date.toString(), "{}", "rev",
        state = ExecutionState.active,
    )
}
