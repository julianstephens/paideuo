package cloud.cyborgdev.paideuo

import org.junit.Assert.assertFalse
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
}
