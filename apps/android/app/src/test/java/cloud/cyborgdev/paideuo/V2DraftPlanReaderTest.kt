package cloud.cyborgdev.paideuo

import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.Json
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class V2DraftPlanReaderTest {
    private fun plan(
        executable: Boolean = false,
        programId: String = "program-1",
        date: String = "2027-01-08",
    ) = """
      {
        "schemaVersion":2,"kind":"v2_program_revision_state",
        "programId":"$programId","importable":false,
        "revisionCount":2,"stateHash":"${"a".repeat(64)}",
        "executionEnabled":$executable,"completionEnabled":false,
        "offlineSyncAuthority":"unverified",
        "receipts":[{"operationId":"move-1"}],
        "model":{
          "modelVersion":2,"programKey":"$programId",
          "cycles":[{"key":"nine-day","kind":"micro","durationDays":9}],
          "tracks":[{"key":"climb"},{"key":"strength"}],
          "relativeDays":[
            {"cycleKey":"nine-day","dayIndex":3,"kind":"rest","protectedRest":true},
            {"cycleKey":"nine-day","dayIndex":6,"kind":"training","protectedRest":false}
          ],
          "contributions":[
            {"trackKey":"climb","ruleKey":"hard","ordinal":1,
             "plannedLocalDate":"$date",
             "prescriptionSnapshot":{"title":"Climbing"}},
            {"trackKey":"strength","ruleKey":"squat","ordinal":1,
             "plannedLocalDate":"2027-01-09",
             "prescriptionSnapshot":{"title":"Strength"}}
          ]
        }
      }
    """.trimIndent()

    @Test fun nonweeklyPlanRemainsDistinctFromExecutableV1Schedule() {
        val result = inspectV2DraftPlan(
            "program-1", Json.parseToJsonElement(plan()) as JsonObject)
        assertEquals(9, result.cycles.single().durationDays)
        assertEquals(listOf("climb", "strength"), result.trackKeys)
        assertEquals(listOf("nine-day" to 3), result.protectedRelativeDays)
        assertEquals(listOf("2027-01-08","2027-01-09"),
            result.contributions.map { it.plannedLocalDate })
        assertEquals("Climbing", result.contributions.first().title)
        assertEquals(2, result.revisionCount)
        assertFalse(result.executable)
        assertFalse(result.canRecordCompletion)
    }

    @Test fun rejectsForgedAuthorityForeignProgramAndInvalidDates() {
        assertThrows(IllegalArgumentException::class.java) {
            inspectV2DraftPlan(
                "program-1",Json.parseToJsonElement(plan(executable=true)) as JsonObject)
        }
        assertThrows(IllegalArgumentException::class.java) {
            inspectV2DraftPlan(
                "program-1",Json.parseToJsonElement(plan(programId="other")) as JsonObject)
        }
        assertThrows(IllegalArgumentException::class.java) {
            inspectV2DraftPlan(
                "program-1",Json.parseToJsonElement(plan(date="2027-02-30")) as JsonObject)
        }
    }

    @Test fun readerUsesOnlyVersionedReadEndpoint() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            server.enqueue(
                MockResponse().setResponseCode(200)
                    .addHeader("Content-Type","application/json")
                    .setBody(plan())
            )
            val reader = V2DraftPlanReader(createPaideuoApi(server.url("/").toString()))
            val result = reader.inspect("program-1", "token")
            assertEquals(2, result.contributions.size)
            val req = server.takeRequest(5, TimeUnit.SECONDS)!!
            assertEquals(
                "/api/paideuo/programs/program-1/v2/interchange/revision-state",
                req.path
            )
            assertEquals("GET", req.method)
            assertEquals("token", req.getHeader("Authorization"))
            assertEquals(1, server.requestCount)
            assertTrue(result.conflictCodes.isEmpty())
        }
    }
}
