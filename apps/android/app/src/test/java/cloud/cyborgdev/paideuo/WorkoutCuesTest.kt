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

    private fun cues(kind: String, protocolFields: String = "", targets: String = "null"): WorkoutCues {
        val protocol = listOf(""""kind":"$kind"""", protocolFields).filter { it.isNotEmpty() }.joinToString(",")
        val component = apiJson.decodeFromString<PrescriptionComponent>(
            """{"name":"Cardio","instructions":"","durationMin":null,
                "samplingProtocol":{$protocol},"targets":$targets}""",
        )
        return WorkoutCues(component)
    }
}
