package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.CalendarSession
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import retrofit2.HttpException

class PaideuoApiTest {
    @Test
    fun signsInRefreshesAndReadsCalendar() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(json("""{"token":"first","record":{"id":"owner","email":"owner@example.test"}}"""))
            server.enqueue(json("""{"token":"second","record":{"id":"owner"}}"""))
            server.enqueue(json("""
                [{
                  "id":"session", "scheduledDate":"2026-12-07", "originalDate":"2026-12-07",
                  "timezone":"UTC", "manuallyMoved":false, "programId":null, "programName":null,
                  "status":"planned", "revision":"rev-1", "completion":null, "componentResults":[],
                  "sessionLoad":null, "futureField":true,
                  "prescription":{
                    "title":"Limit bouldering", "sessionType":"climbing", "description":"",
                    "plannedDurationMin":45, "plannedIntensity":null, "notes":"Rest well",
                    "components":[{
                      "name":"Warm up", "instructions":"", "durationMin":null,
                      "samplingProtocol":{"kind":"walking","intervalMinutes":5}
                    }]
                  }
                }]
            """))
            val api = createPaideuoApi(server.url("/").toString())
            val auth = api.signIn(PasswordCredentials("owner@example.test", "test-password"))
            val refreshed = api.refresh(auth.token)
            val day = "2026-12-07"
            val row = apiJson.decodeFromJsonElement<CalendarSession>(api.schedule(refreshed.token, day, day).single())
            assertEquals("owner", refreshed.record.id)
            assertEquals(CalendarSession.Status.planned, row.status)
            assertEquals("Limit bouldering", row.prescription.title)
            assertEquals(45L, row.prescription.plannedDurationMin)
            val component = row.prescription.components.single()
            assertEquals("Warm up", component.name)
            assertEquals(5, component.samplingProtocol?.intervalMinutes)
            val signIn = server.takeRequest()
            assertEquals("POST", signIn.method)
            assertEquals("/api/collections/paideuo_users/auth-with-password", signIn.path)
            val credentials = Json.parseToJsonElement(signIn.body.readUtf8()).jsonObject
            assertEquals("owner@example.test", credentials.getValue("identity").jsonPrimitive.content)
            assertEquals("test-password", credentials.getValue("password").jsonPrimitive.content)
            val refresh = server.takeRequest()
            assertEquals("POST", refresh.method)
            assertEquals("/api/collections/paideuo_users/auth-refresh", refresh.path)
            assertEquals("first", refresh.getHeader("Authorization"))
            val schedule = server.takeRequest()
            assertEquals("GET", schedule.method)
            assertEquals("/api/paideuo/calendar?start=$day&end=$day", schedule.path)
            assertEquals("second", schedule.getHeader("Authorization"))
        }
    }

    @Test
    fun preservesHttpStatusForSessionRejectionAndTransientFailure() = runBlocking {
        MockWebServer().use { server ->
            val api = createPaideuoApi(server.url("/").toString())
            for (status in listOf(401, 503)) {
                server.enqueue(json("{}").setResponseCode(status))
                try {
                    api.schedule("test-token", "2026-12-07", "2026-12-07")
                    fail("Expected HTTP $status")
                } catch (error: HttpException) {
                    assertEquals(status, error.code())
                }
            }
        }
    }

    @Test
    fun heartRateStatusAndExplicitRetryUseTheExistingAuthenticatedContract() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(json("""{"available":true,"connected":true,"eligible":true,
                "recording":null,"summary":{"outcome":"empty","attemptedAt":1796900000000},
                "nextSyncAt":null}"""))
            server.enqueue(json("""{"available":true,"connected":true,"eligible":true,
                "recording":{"provider":"google-health","sampleCount":200,"stale":false,"sources":["wahoo"]},
                "summary":{"outcome":"samples_found","attemptedAt":1796900300000},"nextSyncAt":null}"""))
            val api = createPaideuoApi(server.url("/").toString())
            val status = HeartRateSyncStatus.from(api.heartRateCheck("session-token", "workout-1"))
            assertEquals(HeartRateSyncKind.WAITING, status.kind)
            val updated = HeartRateSyncStatus.from(api.syncHeartRate("session-token", "workout-1"))
            assertEquals(HeartRateSyncKind.READY, updated.kind)
            val initial = server.takeRequest()
            assertEquals("GET", initial.method)
            assertEquals("/api/paideuo/v1/google-health/workouts/workout-1/check", initial.path)
            assertEquals("session-token", initial.getHeader("Authorization"))
            val retry = server.takeRequest()
            assertEquals("POST", retry.method)
            assertEquals(initial.path, retry.path)
            assertEquals("session-token", retry.getHeader("Authorization"))
            assertEquals("", retry.body.readUtf8())
        }
    }

    @Test
    fun recordingAndComponentRangeEditsUseAuthenticatedVersionedEndpoints() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(json("""{"provider":"health-connect","startedAt":1000,"stoppedAt":11000,
                "stale":false,"series":[{"source":{"id":"wahoo","app":"Wahoo"},"samples":[[1000,140]]}]}"""))
            server.enqueue(json("""{"basis":{"startedAt":1000,"stoppedAt":11000,"exerciseId":null},
                "current":true,"components":[{"key":"cycling","name":"Cycling"}],"saved":null}"""))
            server.enqueue(json("""{"basis":{"startedAt":1000,"stoppedAt":11000,"exerciseId":null},
                "current":true,"components":[{"key":"cycling","name":"Cycling"}],
                "saved":{"revision":"rev-1","stale":false,"basis":{"startedAt":1000,"stoppedAt":11000,"exerciseId":null},
                "ranges":[{"componentKey":"cycling","startOffsetMs":0,"endOffsetMs":10000}]}}"""))
            val api = createPaideuoApi(server.url("/").toString())
            val recording = HeartRecording.from(api.heartRateRecording("auth-token", "session-a"))
            assertEquals("health-connect", recording.provider)
            val original = HeartRangeState.from(api.componentRanges("auth-token", "session-a"))
            assertTrue(original.editable(recording))
            val updated = HeartRangeState.from(api.saveComponentRanges("auth-token", "session-a",
                original.request("save", listOf(HeartRange("cycling", 0, 10000)))))
            assertEquals("rev-1", updated.revision)
            val endpoint = "/api/paideuo/v1/google-health/workouts/session-a"
            val first = server.takeRequest()
            assertEquals("GET", first.method)
            assertEquals(endpoint + "/recording", first.path)
            val second = server.takeRequest()
            assertEquals("GET", second.method)
            assertEquals(endpoint + "/component-ranges", second.path)
            val third = server.takeRequest()
            assertEquals("PATCH", third.method)
            assertEquals(endpoint + "/component-ranges", third.path)
            assertEquals("auth-token", third.getHeader("Authorization"))
            val payload = apiJson.parseToJsonElement(third.body.readUtf8()).jsonObject
            assertEquals("save", payload.getValue("action").jsonPrimitive.content)
            assertEquals(10000L, payload.getValue("ranges").jsonArray.single().jsonObject.hrLong("endOffsetMs"))
        }
    }

    private fun json(body: String) = MockResponse()
        .setHeader("Content-Type", "application/json")
        .setBody(body)
}
