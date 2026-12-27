package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.CheckInPreferences
import java.time.LocalDate
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException

class TrainingLogTest {
    private val date = LocalDate.parse("2026-12-08")
    private val auth = SavedSession("token", "owner")

    @Test
    fun displayCatalogsReuseRequestsButRetryAndAccountChangeForceNewReads() = runBlocking {
        MockWebServer().use { server ->
            var current = auth
            val log = TrainingLog(createPaideuoApi(server.url("/").toString()), { current }) {}
            val preferences = """{"disabled":[],"hiddenCharts":[],"hiddenSummary":[],"durationUnit":"hours",
                "planNutritionView":"dashboard","calendarMacroTolerance":{"withinPercent":7.5,"warningPercent":15}}"""
            server.enqueue(response(preferences))
            assertEquals("hours", log.checkInPreferences("owner").durationUnit.value)
            assertEquals("hours", log.checkInPreferences("owner").durationUnit.value)
            assertEquals(1, server.requestCount)
            server.enqueue(response(preferences.replace("hours", "minutes")))
            assertEquals("minutes", log.checkInPreferences("owner", force = true).durationUnit.value)
            server.enqueue(response("""{"definitions":[],"schemaVersion":1}"""))
            assertTrue(log.definitions("owner").isEmpty())
            assertTrue(log.definitions("owner").isEmpty())
            assertEquals(3, server.requestCount)
            log.clearDisplayReads()
            current = SavedSession("other-token", "other-owner")
            server.enqueue(response(preferences))
            assertEquals("hours", log.checkInPreferences("other-owner").durationUnit.value)
            assertEquals(4, server.requestCount)
        }
    }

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
    fun aWeightSuggestionKeepsItsSourceOnlyUntilTheWeightIsEdited() {
        val preferences = apiJson.decodeFromString<CheckInPreferences>(
            """{"disabled":[],"hiddenCharts":[],"hiddenSummary":[],"durationUnit":"hours",
                "planNutritionView":"dashboard","calendarMacroTolerance":{"withinPercent":7.5,"warningPercent":15}}""",
        )
        val day = CheckInDay(preferences = preferences)
        val suggested = json("""{"morningWeightKg":"70.25","googleHealthWeightId":"scale-1"}""")
        assertEquals(
            json("""{"morningWeightKg":70.25,"googleHealthWeightId":"scale-1"}"""),
            checkInPatch(day, suggested).fields,
        )
        val withNotes = updateCheckInDraft(suggested, "notes", "Training day")
        assertEquals(JsonPrimitive("scale-1"), checkInPatch(day, withNotes).fields["googleHealthWeightId"])
        val manual = updateCheckInDraft(suggested, "morningWeightKg", "70.5")
        assertEquals(json("""{"morningWeightKg":70.5}"""), checkInPatch(day, manual).fields)
        val existing = day.copy(entry = json("""{"morningWeightKg":71}"""))
        assertEquals(setOf("morningWeightKg"), checkInPatch(existing, suggested).invalid)
        assertTrue(checkInPatch(existing, suggested).fields.isEmpty())
    }

    @Test
    fun PlanDefinedProtocolsRenderAndSubmitThroughTheCanonicalApi() = runBlocking {
        MockWebServer().use { server ->
            val log = TrainingLog(createPaideuoApi(server.url("/").toString()), { auth }) {}
            val definitionJson = """{
                "id":"testdefinition1","slug":"repeat_test","version":2,"name":"Repeat test",
                "description":"Protocol created in web Plan","status":"published",
                "fields":[
                    {"key":"reps","label":"Repeats","type":"number","required":true,"min":1},
                    {"key":"grip","label":"Grip","type":"enum","required":true,
                        "choices":["open","half"]},
                    {"key":"time","label":"Time","type":"duration","required":false,"min":1},
                    {"key":"context","label":"Context","type":"text","required":false}
                ]
            }"""
            server.enqueue(response("""{"definitions":[$definitionJson],"schemaVersion":1}"""))
            val definition = log.definitions("owner").single()
            assertEquals("/api/paideuo/v1/performance-measurements/definitions", server.takeRequest().path)
            val invalid = performanceValues(definition, json("""{"reps":"-1","grip":"other","time":"1.5"}"""))
            assertEquals(setOf("reps", "grip", "time"), invalid.invalid)
            val values = performanceValues(definition, json("""{"reps":"6","grip":"open","time":"10","context":"Overhang"}"""))
            assertTrue(values.invalid.isEmpty())
            assertEquals(json("""{"reps":6.0,"grip":"open","time":10,"context":"Overhang"}"""), values.values)
            val write = PerformanceWrite(
                definitionId = definition.id, recordedAt = "2026-12-08T17:00:00Z",
                localDate = date.toString(), values = values.values,
                notes = "Warm-up", operationId = "00000000-0000-4000-8000-000000000001",
            )
            val record = """{
                "id":"savedrecord1","definitionId":"testdefinition1",
                "definitionVersion":2,"definitionSnapshot":$definitionJson,
                "recordedAt":"2026-12-08T17:00:00Z","localDate":"$date",
                "values":${values.values},"notes":"Warm-up"
            }"""
            server.enqueue(response("{}").setResponseCode(503))
            val first = runCatching { log.record("owner", write) }
            assertEquals(503, (first.exceptionOrNull() as HttpException).code())
            val firstRequest = server.takeRequest()
            assertEquals("/api/paideuo/v1/performance-measurements/records", firstRequest.path)
            val payload = json(firstRequest.body.readUtf8())
            assertEquals(JsonPrimitive(write.operationId), payload["operationId"])
            server.enqueue(response(record))
            val saved = log.record("owner", write)
            assertEquals(payload, json(server.takeRequest().body.readUtf8()))
            assertEquals(values.values, saved.values)
            assertEquals(definition.id, saved.definitionId)

            server.enqueue(response("""{"records":[$record],"nextCursor":null,"hasMore":false}"""))
            assertEquals(saved, log.previous("owner", definition, date))
            assertEquals(
                "/api/paideuo/v1/performance-measurements/records?definitionId=testdefinition1&end=$date&limit=1",
                server.takeRequest().path,
            )
            server.enqueue(response("""{"records":[],"nextCursor":null,"hasMore":false}"""))
            val history = log.history("owner", definition, "2026-12-08T17:00:00Z")
            assertNull(history.nextCursor)
            assertTrue(history.records.isEmpty())
            assertEquals(
                "/api/paideuo/v1/performance-measurements/records?definitionId=testdefinition1&cursor=2026-12-08T17%3A00%3A00Z&limit=20",
                server.takeRequest().path,
            )
        }
    }

    private fun json(body: String) = apiJson.decodeFromString<JsonObject>(body)
    private fun response(body: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(body)
}
