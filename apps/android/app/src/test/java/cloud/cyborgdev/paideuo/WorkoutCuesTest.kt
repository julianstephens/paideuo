package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkoutCuesTest {
    @Test
    fun cyclingIntervalsPromptDuringWorkAndPauseBetweenBouts() {
        val cues = cues("cycling_4x4")
        assertNull(cues.due(59))
        assertEquals(MeasurementCue(60, power = true, talk = false, bout = 1, minute = 1), cues.due(60))
        assertEquals(4, cues.due(240)?.minute)
        assertEquals("recovery", cues.phases[1].type.value)
        assertNull(cues.due(255))
        assertEquals(2, cues.due(480)?.bout)
        assertEquals(4, cues.phases.count { it.type.value == "work" })
    }

    @Test
    fun retainsMissedCyclingSlotsAndOffersOneBikeObservationPerBout() {
        val continuous = cues("cycling_continuous")
        assertNull(continuous.due(370))
        assertEquals(listOf(300L), continuous.available(370).map { it.seconds })
        assertTrue(continuous.available(370).single().bikeFields)

        val intervals = cues("cycling_4x4")
        val available = intervals.available(250)
        assertEquals(listOf(1, 2, 3, 4), available.mapNotNull { it.minute })
        val bike = available.single { it.bikeFields }
        assertTrue(bike.talk)
        assertEquals(intervals.eventId("old", "bike", bike), intervals.eventId("new", "bike", bike))
    }

    @Test
    fun walkingPromptsUseThePrescriptionAndExcludeWarmupAndCooldown() {
        val cues = cues(
            "walking",
            """"intervalMinutes":5""",
            """{"segments":[
                {"type":"warmup","duration_seconds":120},
                {"type":"work","duration_seconds":600},
                {"type":"cooldown","duration_seconds":300}
            ]}""",
        )
        assertNull(cues.due(419))
        assertEquals(MeasurementCue(420, power = false, talk = true), cues.due(420))
        assertEquals(300L, cues.workSeconds(420))
        assertTrue(cues.due(720)?.talk == true)
        assertNull(cues.due(1020))
    }

    @Test
    fun runWalkPhasesUsePrescribedBoundariesAndModality() {
        val runWalk = cues("run_walk", targets = """{"segments":[
            {"type":"warmup","duration_seconds":30,"modality":"walking"},
            {"type":"work","duration_seconds":60,"modality":"running"},
            {"type":"recovery","duration_seconds":45,"modality":"walking"},
            {"type":"cooldown","duration_seconds":15}
        ]}""")
        assertEquals(listOf(0L, 30L, 90L, 135L), runWalk.phases.map { it.start })
        assertEquals(listOf(30L, 90L, 135L, 150L), runWalk.phases.map { it.end })
        assertEquals(listOf("walking", "running", "walking", null), runWalk.phases.map { it.modality })
        assertNull(runWalk.due(90))
        val repeated = cues("run_walk", targets = """{"work_seconds":60,"rest_seconds":30,"repetitions":2}""")
        assertEquals(listOf(60L, 90L, 150L), repeated.phases.map { it.end })
    }

    @Test
    fun notificationCueDeadlinesUseActiveTimeAcrossAPause() {
        val prescription = """{
            "title":"Intervals","sessionType":"climbing","description":"","notes":"",
            "plannedDurationMin":null,"plannedIntensity":null,
            "components":[{"key":"run","name":"Run","instructions":"","durationMin":null,"classification":"aerobic",
            "samplingProtocol":{"kind":"run_walk"},
            "targets":{"work_seconds":60,"rest_seconds":30,"repetitions":2}}]
        }"""
        val execution = WorkoutExecution(
            "exec", "origin", "owner", "session", "2026-12-07", prescription, "revision",
            state = ExecutionState.active, startedAtMs = 100_000L, elapsedMs = 20_000L,
            activeWallMs = 300_000L, activeMonotonicMs = 250_000L, activeBoot = 1,
        )
        val section = TimerSection(
            "exec", "run", SectionTarget.Component("run"), "Run", 105_000L,
            workoutElapsedAtStartMs = 5_000L,
        )
        val now = ExecutionTime(320_000L, 270_000L, 1)
        assertEquals(listOf(65_000L, 95_000L, 155_000L), ActiveWorkoutTimer(execution, section, null).cueTimes(now))
        assertEquals(listOf(75_000L), ActiveWorkoutTimer(execution, null, 75_000L).cueTimes(now))
    }

    @Test
    fun observationNotificationsUseExactScheduledSlotAndActiveClockOffset() {
        val prescription = """{
            "title":"Cycling","sessionType":"conditioning","description":"","notes":"",
            "plannedDurationMin":null,"plannedIntensity":null,
            "components":[{"key":"bike","name":"Bike","instructions":"","durationMin":40,
            "classification":"aerobic","samplingProtocol":{"kind":"cycling_endurance"}}]
        }"""
        val execution = WorkoutExecution(
            "exec", "origin", "owner", "session", "2026-12-07", prescription, "revision",
            state = ExecutionState.active, startedAtMs = 100_000L, elapsedMs = 20_000L,
            activeWallMs = 300_000L, activeMonotonicMs = 250_000L, activeBoot = 1,
        )
        val section = TimerSection("exec", "section", SectionTarget.Component("bike"), "Bike", 105_000L,
            workoutElapsedAtStartMs = 5_000L)
        val now = ExecutionTime(320_000L, 270_000L, 1)
        val timer = ActiveWorkoutTimer(execution, section, 75_000L)
        assertTrue(605_000L in timer.cueTimes(now))
        assertNull(timer.observationAt(75_000L, now))
        assertNull(timer.observationAt(606_000L, now))
        val observation = checkNotNull(timer.observationAt(605_000L, now))
        assertEquals("section:600", observation.eventId)
        assertEquals("bike", observation.componentKey)
        assertEquals(600L, observation.cueSeconds)
        assertTrue(observation.cue.talk)
        assertTrue(observation.cue.power)
    }

    @Test
    fun manualObservationsRespectProtocolAndExistingSlots() {
        val continuous = cues("cycling_continuous")
        assertEquals(listOf(300L, 600L), continuous.measurementDeadlines().take(2))
        assertEquals(42L, continuous.manualCue(42, emptySet(), "section", "bike")?.seconds)
        assertTrue(continuous.manualCue(42, emptySet(), "section", "bike")!!.bikeFields)
        assertTrue(cues("walking").manualCue(42, emptySet(), "section", "walk")!!.talk)
        assertNull(continuous.manualCue(21601, emptySet(), "section", "bike"))

        val intervals = cues("cycling_4x4")
        val first = intervals.manualCue(60, emptySet(), "section", "bike")!!
        assertEquals(1, first.minute)
        val saved = setOf(intervals.eventId("section", "bike", first))
        val representative = intervals.manualCue(60, saved, "section", "bike")!!
        assertTrue(representative.bikeFields)
        assertNull(intervals.manualCue(60, saved + intervals.eventId("section", "bike", representative), "section", "bike"))
    }

    private fun cues(kind: String, protocolFields: String = "", targets: String = "null"): WorkoutCues {
        val protocol = listOf(""""kind":"$kind"""", protocolFields).filter { it.isNotEmpty() }.joinToString(",")
        val component = apiJson.decodeFromString<PrescriptionComponent>(
            """{"name":"Cardio","instructions":"","durationMin":null,
                "samplingProtocol":{$protocol},"targets":$targets}""",
        )
        return WorkoutCues(component)
    }
}
