package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Test

class MeasurementFixtureTest {
    @Test
    fun sharedFullCompleteness() {
        val corpus = apiJson.parseToJsonElement(File(requireNotNull(System.getProperty("paideuo.measurementFixtures"))).readText()).jsonObject
        for (fixture in corpus.getValue("fixtures").jsonArray.map { it.jsonObject }) {
            val id = fixture.getValue("id").jsonPrimitive.content
            val result = evaluateOfflineCompleteness(fixture.getValue("session").jsonObject)
            val expected = fixture.getValue("expected").jsonObject
            val missing = expected.getValue("missing").jsonArray.map { apiJson.decodeFromString<OutcomeReference>(it.toString()) }.toSet()
            assertEquals(id, missing, result.outcomes.filter { it.state == "missing" }.map { it.reference }.toSet())
            assertEquals(id, expected.getValue("state").jsonPrimitive.content, result.state)
            assertEquals(id, expected.getValue("indeterminate").jsonArray.map { it.jsonPrimitive.content }.toSet(), result.indeterminate.toSet())
        }
    }

    @Test
    fun sharedReachedCueOpportunities() {
        val file = File(requireNotNull(System.getProperty("paideuo.measurementFixtures")))
        val corpus = apiJson.parseToJsonElement(file.readText()).jsonObject
        assertEquals(1, corpus.getValue("version").jsonPrimitive.int)
        for (fixture in corpus.getValue("fixtures").jsonArray.map { it.jsonObject }) {
            val id = fixture.getValue("id").jsonPrimitive.content
            val session = fixture.getValue("session").jsonObject
            val prescription = session.getValue("prescription").jsonObject
            val completion = session.getValue("completion").jsonObject
            val expected = fixture.getValue("expected").jsonObject
            val actual = mutableListOf<OutcomeReference>()
            if (session.string("status") == "completed" && prescription.string("optional") != "true" && prescription.string("sessionType") != "rest") {
                for (raw in prescription.getValue("components").jsonArray) {
                    val component = apiJson.decodeFromString<PrescriptionComponent>(raw.toString())
                    if (component.optional == true) continue
                    val key = component.key ?: continue
                    val fields = component.samplingProtocol?.requiredCueMeasurements.orEmpty().map { it.value }
                    val sections = (completion["timing"] as? JsonObject)?.get("sections") as? JsonArray ?: JsonArray(emptyList())
                    val seconds = sections.map { it.jsonObject }.filter { section ->
                        val target = section.getValue("target").jsonObject
                        target.string("kind") == "component" && target.string("key") == key
                    }.maxOfOrNull { ((it["activeDurationMs"] as? JsonPrimitive)?.long ?: (it.getValue("stoppedAt").jsonPrimitive.long - it.getValue("startedAt").jsonPrimitive.long)) / 1000 }
                        ?: session.getValue("componentResults").jsonArray.map { it.jsonObject }
                            .firstOrNull { it.string("componentKey") == key }?.string("durationMin")?.toLongOrNull()?.times(60)
                        ?: continue
                    val generator = WorkoutCues(component)
                    for (cue in generator.requiredCues(seconds)) {
                        val workTime = generator.workSeconds(cue.seconds)
                        if (workTime <= 0) continue
                        val cueKey = when {
                            cue.minute != null -> "bout:${cue.bout}:minute:${cue.minute}"
                            cue.phase != null -> "bout:${cue.bout}:${cue.phase}"
                            else -> "elapsed:$workTime"
                        }
                        for (field in fields) if (if (field == "watts") cue.power else cue.talk)
                            actual.add(OutcomeReference("cue", field, key, cueKey))
                    }
                }
            }
            val expectedRefs = expected.getValue("opportunities").jsonArray.map {
                apiJson.decodeFromString<OutcomeReference>(it.toString())
            }
            assertEquals(id, expectedRefs.toSet(), actual.toSet())
        }
    }
}
