package cloud.cyborgdev.paideuo

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WorkoutCompletionTest {
    @Test
    fun cyclingBenchmarkSetupAndResultSyncWithoutScheduledObservations() {
        val start = 1_796_695_200_000L
        val end = start + 258_000L
        val execution = WorkoutExecution(
            "attempt", "origin", "owner", "benchmark", "2026-12-08",
            """{"title":"Benchmark","sessionType":"conditioning","description":"","notes":"",
            "plannedDurationMin":15,"plannedIntensity":null,"components":[
              {"key":"bike","name":"Bike benchmark","classification":"aerobic","instructions":"","durationMin":15,
               "samplingProtocol":{"kind":"cycling_benchmark"}}
            ]}""", "revision", state = ExecutionState.finished, startedAtMs = start, finishedAtMs = end,
        ).withProgress(WorkoutProgress(
            completedDate = "2026-12-08",
            components = mapOf(0 to ComponentProgress(
                status = ComponentStatus.Complete,
                benchmark = BenchmarkResult("Gym bike 4", 8.0, 80.0, 172.0, 79.0, 258, 8.0),
            )),
        ))
        val section = TimerSection("attempt", "bike", SectionTarget.Component("bike"), "Bike", start, end)
        val payload = execution.completionPayload(
            WorkoutReviewData(listOf(section), emptyList(), ExecutionTime(end, 258_000, 1)),
        )
        val log = payload.getValue("completion").jsonObject
            .getValue("aerobicMeasurements").jsonArray.single().jsonObject
        assertEquals("cycling_benchmark", log.getValue("protocol").jsonObject
            .getValue("kind").let { (it as JsonPrimitive).content })
        assertEquals(JsonPrimitive("Gym bike 4"), log.getValue("benchmark").jsonObject["bike"])
        assertEquals(JsonPrimitive(8.0), log.getValue("benchmark").jsonObject["resistance"])
        assertEquals(JsonPrimitive(80.0), log.getValue("benchmark").jsonObject["targetRpm"])
        assertEquals(JsonPrimitive(172.0), log["consoleWatts"])
        assertEquals(JsonPrimitive(79.0), log["consoleRpm"])
        assertEquals(JsonPrimitive(258L), log["benchmarkSeconds"])
        assertEquals(JsonPrimitive(8.0), log["benchmarkRpe"])
        assertEquals(0, log.getValue("samples").jsonArray.size)
    }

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
