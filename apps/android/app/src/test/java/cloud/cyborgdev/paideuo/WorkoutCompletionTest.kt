package cloud.cyborgdev.paideuo

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WorkoutCompletionTest {
    @Test
    fun translatesLegacyCyclingObservationsAndKeepsLocalMetadataOutOfTheRequest() {
        val start = 1_796_695_200_000L
        val end = start + 240_000
        val execution = WorkoutExecution(
            "attempt", "origin", "owner", "session", "2026-12-08",
            """{"title":"Cycling","sessionType":"conditioning","description":"","notes":"",
            "plannedDurationMin":4,"plannedIntensity":null,"components":[
              {"key":"bike","name":"Bike","classification":"aerobic","instructions":"","durationMin":4,
               "samplingProtocol":{"kind":"cycling_4x4"}}
            ]}""", "revision", state = ExecutionState.finished, startedAtMs = start, finishedAtMs = end,
        ).withProgress(WorkoutProgress(completedDate = "2026-12-08"))
        val section = TimerSection("attempt", "section", SectionTarget.Component("bike"), "Bike", start, end)
        val sample = PendingMeasurement(
            "attempt", "old-id", start + 60_000, "aerobic_sample",
            apiJson.parseToJsonElement("""{
                "componentKey":"bike","sectionId":"section","sectionStartedAt":"${java.time.Instant.ofEpochMilli(start)}",
                "elapsedSeconds":60,"cueSeconds":60,"bout":1,"minute":1,"watts":200
            }"""), true,
        )
        val payload = execution.completionPayload(
            WorkoutReviewData(listOf(section), listOf(sample), ExecutionTime(end, 240_000, 1)),
        )
        val completion = payload.getValue("completion").jsonObject
        val log = completion.getValue("aerobicMeasurements").jsonArray.single().jsonObject
        val observation = log.getValue("samples").jsonArray.single().jsonObject
        assertEquals(JsonPrimitive(start), observation["sectionStartedAt"])
        assertEquals(JsonPrimitive(1), observation["minute"])
        assertEquals(JsonPrimitive(200), observation["watts"])
        assertNull(observation["sectionId"])
        assertNull(observation["componentKey"])
        val result = payload.getValue("componentResults").jsonArray.single().jsonObject
        assertEquals(JsonPrimitive(4L), result["durationMin"])
    }
}
