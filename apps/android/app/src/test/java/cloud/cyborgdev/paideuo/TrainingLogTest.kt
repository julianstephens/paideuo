package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.CheckInPreferences
import cloud.cyborgdev.paideuo.contracts.models.MeasurementWrite
import java.time.LocalDate
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException

class TrainingLogTest {
    private val date = LocalDate.parse("2026-12-08")
    private val auth = SavedSession("token", "owner")

    @Test
    fun checkInPatchHonorsSettingsAndClearsOnlyEditedFields() {
        val preferences = apiJson.decodeFromString<CheckInPreferences>(
            """{"disabled":["hunger"],"hiddenCharts":[],"hiddenSummary":[],"durationUnit":"minutes",
                "planNutritionView":"dashboard","calendarMacroTolerance":{"withinPercent":7.5,"warningPercent":15}}""",
        )
        val existing = json("""{"sleepHours":7.5,"readiness":4,"energy":3,"hunger":5,"notes":"Travel"}""")
        val day = CheckInDay(existing, preferences)
        assertEquals("450", recoveryCheckIn.first().display(existing, minutes = true))
        val patch = checkInPatch(day, json("""{"sleepHours":"480","energy":"","hunger":"1","notes":" Travel ","skippedMeals":"0"}"""))
        assertEquals(json("""{"sleepHours":8.0,"skippedMeals":0,"energy":null}"""), patch.fields)
        assertTrue(patch.invalid.isEmpty())
        assertTrue(checkInPatch(day, json("""{"sleepHours":"450.0","readiness":"4"}""")).fields.isEmpty())
        assertEquals(
            setOf("sleepHours", "readiness", "morningWeightKg", "restingHeartRate"),
            checkInPatch(day, json("""{"sleepHours":"1441","readiness":"6","morningWeightKg":"0","restingHeartRate":"60.5"}""")).invalid,
        )
    }

    @Test
    fun selectedDateAndExplicitNullReachTheDailyCheckInApi() = runBlocking {
        MockWebServer().use { server ->
            val log = TrainingLog(createPaideuoApi(server.url("/").toString()), { auth }) {}
            server.enqueue(response("""{"date":"$date","energy":null}"""))
            val patch = JsonObject(mapOf("energy" to JsonNull))
            assertEquals(JsonNull, log.saveCheckIn("owner", date, patch)["energy"])
            val request = server.takeRequest()
            assertEquals("PUT", request.method)
            assertEquals("/api/paideuo/check-ins/$date", request.path)
            assertEquals("token", request.getHeader("Authorization"))
            assertEquals(patch, json(request.body.readUtf8()))
        }
    }

    @Test
    fun aDifferentProtocolUsesItsOwnFieldsAndReplaysTheSameWriteAfterFailure() = runBlocking {
        MockWebServer().use { server ->
            val log = TrainingLog(createPaideuoApi(server.url("/").toString()), { auth }) {}
            val definitionJson = """{
                "key":"repeat-test","version":2,"title":"Repeat test",
                "setup":[{"label":"Wall","value":"Overhang"}],
                "fields":[
                    {"key":"reps","label":"Repeats","type":"integer","required":true,"minimum":1},
                    {"key":"grip","label":"Grip","type":"choice","required":true,
                        "choices":[{"value":"open","label":"Open hand"}]},
                    {"key":"time","label":"Time","type":"decimal","required":false,"unit":"sec"}
                ]
            }"""
            server.enqueue(response("[$definitionJson]"))
            val definition = log.definitions("owner").single()
            assertEquals("/api/paideuo/measurement-definitions", server.takeRequest().path)
            val invalid = performanceValues(definition, json("""{"reps":"1.5","grip":"other"}"""))
            assertEquals(setOf("reps", "grip"), invalid.invalid)
            val values = performanceValues(definition, json("""{"reps":"6","grip":"open"}"""))
            assertTrue(values.invalid.isEmpty())
            assertEquals(json("""{"reps":6,"grip":"open"}"""), values.values)
            val write = MeasurementWrite(definition.key, definition.version, date.toString(), "retried", values.values, "Warm-up")
            val attempt = """{"id":"attempt","date":"$date","recordedAt":1796774400000,
                "definition":$definitionJson,"values":${values.values},"notes":"Warm-up"}"""
            server.enqueue(response("{}").setResponseCode(503))
            val first = runCatching { log.record("owner", write) }
            assertEquals(503, (first.exceptionOrNull() as HttpException).code())
            val request = server.takeRequest()
            val payload = json(request.body.readUtf8())
            assertEquals(JsonPrimitive("retried"), payload["submissionId"])
            server.enqueue(response(attempt))
            val saved = log.record("owner", write)
            assertEquals(payload, json(server.takeRequest().body.readUtf8()))
            assertEquals(values.values, saved.propertyValues)
            assertEquals(definition, saved.definition)

            server.enqueue(response("""{"items":[$attempt],"nextCursor":null}"""))
            assertEquals(saved, log.previous("owner", definition, date))
            assertEquals("/api/paideuo/measurements?definitionKey=repeat-test&version=2&throughDate=$date&limit=1",
                server.takeRequest().path)
            server.enqueue(response("""{"items":[],"nextCursor":null}"""))
            val history = log.history("owner", definition.key, "previous")
            assertNull(history.nextCursor)
            assertFalse(history.items.any())
            assertEquals("/api/paideuo/measurements?definitionKey=repeat-test&before=previous&limit=20",
                server.takeRequest().path)
        }
    }

    private fun json(body: String) = apiJson.decodeFromString<JsonObject>(body)
    private fun response(body: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(body)
}
