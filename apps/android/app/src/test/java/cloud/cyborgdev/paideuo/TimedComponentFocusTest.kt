package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TimedComponentFocusTest {
    @Test
    fun liveIntervalCountdownUsesTheSameElapsedSectionClock() {
        val component = component("""{"work_seconds":120,"rest_seconds":60,"repetitions":2}""", "cycling_4x4")
        val phases = WorkoutCues(component).phases
        val work = timedFocusClock(component, phases, 97_000L)
        assertEquals("00:23", work.time)
        assertEquals("WORK", work.phase)
        assertTrue(work.progress!! > 0.8f)

        val recovery = timedFocusClock(component, phases, 121_000L)
        assertEquals("00:59", recovery.time)
        assertEquals("RECOVERY", recovery.phase)
        assertTrue(recovery.progress!! in 0f..1f)
    }

    @Test
    fun restoresTheSamePhaseForAnySectionElapsedIncludingAfterPause() {
        val component = component("""{"work_seconds":60,"rest_seconds":30,"repetitions":2}""", "run_walk")
        val phases = WorkoutCues(component).phases
        val before = timedFocusClock(component, phases, 75_000L)
        val restored = timedFocusClock(component, phases, 75_000L)
        assertEquals(before, restored)
        assertEquals("00:15", restored.time)
        assertEquals("RECOVERY", restored.phase)
        assertEquals("00:00", timedFocusClock(component, phases, 150_000L).time)
    }

    @Test
    fun continuousAndUntimedComponentsHandleReadyElapsedAndCompletedStates() {
        val continuous = component("null", "cycling_endurance", durationMin = 40)
        assertEquals("00:00", timedFocusClock(continuous, emptyList(), null).time)
        assertEquals("40:00", timedFocusClock(continuous, emptyList(), 0L).time)
        assertEquals("00:23", timedFocusClock(continuous, emptyList(), 2_377_000L).time)
        assertEquals("TARGET REACHED", timedFocusClock(continuous, emptyList(), 2_400_000L).phase)

        val untimed = component("null", "run_walk")
        val display = timedFocusClock(untimed, emptyList(), 62_000L)
        assertEquals("ELAPSED", display.phase)
        assertEquals("01:02", display.time)
        assertNull(display.progress)
    }

    private fun component(targets: String, kind: String, durationMin: Int? = null): PrescriptionComponent =
        apiJson.decodeFromString(
            """{"name":"Timed component","instructions":"","durationMin":${durationMin ?: "null"},
               "samplingProtocol":{"kind":"$kind"},"targets":$targets}""",
        )
}
