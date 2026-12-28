package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.time.LocalDate
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import retrofit2.HttpException

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WorkoutSyncTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val account = ExecutionAccount("https://paideuo.example", "owner")
    private val date = "2026-12-07"
    private val id = "execution"
    private val snapshot = """{
        "title":"Training","sessionType":"strength","description":"","notes":"",
        "plannedDurationMin":null,"plannedIntensity":null,"components":[]
    }"""
    private val start = 1_796_690_000_000
    private val clock = ExecutionClock { ExecutionTime(start + 60_000, 80_000, 1) }

    @Test
    fun remoteAckMustConfirmEachRecordedSetAndItsNote() {
        fun jsonBody(body: String) = apiJson.parseToJsonElement(body).jsonObject
        val sent = jsonBody("""{"componentResults":[{"componentKey":"pull","sets":2,
            "strengthSets":[{"setNumber":1,"notes":"Good grip"},
                            {"setNumber":3,"notes":"Left one undone"}]}]}""")
        val accepted = jsonBody("""{"componentResults":[{"componentKey":"pull","sets":2,
            "strengthSets":[{"setNumber":1,"notes":"Good grip"},
                            {"setNumber":3,"notes":"Left one undone"}]}]}""")
        assertTrue(strengthResultsConfirmed(sent, accepted))
        assertTrue(!strengthResultsConfirmed(sent, jsonBody("""{"componentResults":[]}""")))
        assertTrue(!strengthResultsConfirmed(sent, jsonBody("""{"componentResults":[
            {"componentKey":"pull","strengthSets":[{"setNumber":1,"notes":"Good grip"}]}
        ]}""")))
        assertTrue(!strengthResultsConfirmed(sent, jsonBody("""{"componentResults":[
            {"componentKey":"pull","strengthSets":[{"setNumber":1,"notes":"Good grip"},
            {"setNumber":3,"notes":""}]}
        ]}""")))
        val withoutNotes = jsonBody("""{"componentResults":[{"componentKey":"pull",
            "strengthSets":[{"setNumber":1}]}]}""")
        val normalized = jsonBody("""{"componentResults":[{"componentKey":"pull",
            "strengthSets":[{"setNumber":1,"notes":""}]}]}""")
        assertTrue(strengthResultsConfirmed(withoutNotes, normalized))
    }

    @Test
    fun retriesIdenticalRequestAfterDatabaseReopenThenSendsNewerEdits() = runBlocking {
        val name = UUID.randomUUID().toString()
        try {
            MockWebServer().use { server ->
                server.start()
                val api = createPaideuoApi(server.url("/").toString())
                val initialRequest = database(name).useDatabase { db ->
                    val repo = ExecutionRepository(db, clock)
                    saveWorkout(db, repo)
                    server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
                    val failure = runCatching { WorkoutSync(api, repo).submit(account, id, "token") }.exceptionOrNull()
                    assertTrue(failure is IllegalStateException && failure.message.orEmpty().contains("Could not reach"))
                    val request = server.request().body.readUtf8()
                    assertEquals(json(request), repo.read(account, id)?.progress?.syncPayload)
                    assertEquals(JsonPrimitive(7.0),
                        json(request).getValue("completion").jsonObject["sessionRpe"])
                    repo.beginReview(account, id)
                    repo.saveReview(account, id, WorkoutReviewEdits(
                        emptyMap(), "Updated offline", emptyMap(), sessionRpe = 7.0,
                    ))
                    request
                }
                database(name).useDatabase { db ->
                    val repo = ExecutionRepository(db, clock)
                    assertTrue(repo.read(account, id)?.progress?.sessionRpe == 7.0)
                    server.enqueue(ack("accepted"))
                    server.enqueue(ack("edited"))
                    assertEquals(LocalDate.parse(date), WorkoutSync(api, repo).submit(account, id, "token"))
                    assertEquals(initialRequest, server.request().body.readUtf8())
                    val edit = json(server.request().body.readUtf8())
                    assertEquals("accepted", edit.string("revision"))
                    assertEquals("edit-completion", edit.string("action"))
                    assertEquals("Updated offline", edit.getValue("completion").jsonObject.string("notes"))
                    assertEquals(ExecutionState.synced, repo.read(account, id)?.state)
                    assertNull(repo.read(account, id)?.progress?.syncPayload)
                }
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun confirmsLatestCompatibleConflictBeforeRebasingAndKeepsPayloadOnAuthFailure() = runBlocking {
        database().useDatabase { db ->
            val repo = ExecutionRepository(db, clock)
            saveWorkout(db, repo)
            MockWebServer().use { server ->
                server.start()
                val sync = WorkoutSync(createPaideuoApi(server.url("/").toString()), repo)
                server.enqueue(MockResponse().setResponseCode(409))
                server.enqueue(MockResponse().setBody("""
                    {"id":"session","scheduledDate":"$date","status":"completed","revision":"web",
                    "timezone":"UTC","prescription":$snapshot}
                """))
                assertTrue(runCatching { sync.submit(account, id, "old") }.isFailure)
                assertEquals("PATCH", server.request().method)
                val detail = server.request()
                assertEquals("GET", detail.method)
                assertEquals("/api/paideuo/calendar/sessions/session?date=$date", detail.path)
                assertEquals("web", repo.read(account, id)?.progress?.conflictRevision)
                assertNull(sync.submit(account, id, "old"))
                assertEquals(2, server.requestCount)
                repo.acceptSyncConflict(account, id)

                server.enqueue(MockResponse().setResponseCode(401))
                val failure = runCatching { sync.submit(account, id, "old") }.exceptionOrNull()
                assertTrue(failure is HttpException && failure.isExpiredSession())
                val rejected = server.request()
                val payload = json(rejected.body.readUtf8())
                assertEquals("web", payload.string("revision"))
                assertEquals("edit-completion", payload.string("action"))
                assertEquals(payload, repo.read(account, id)?.progress?.syncPayload)
                assertNull(repo.read(account.copy(ownerId = "other"), id))

                server.enqueue(ack("replacement"))
                sync.submit(account, id, "new")
                val retried = server.request()
                assertEquals("new", retried.getHeader("Authorization"))
                assertEquals(payload, json(retried.body.readUtf8()))
                assertEquals(ExecutionState.synced, repo.read(account, id)?.state)
            }
        }
    }

    @Test
    fun unavailableAckAndUndoMustBeConfirmedBeforeClearingPendingPayload() = runBlocking {
        database().useDatabase { db ->
            val repo = ExecutionRepository(db, clock)
            val required = snapshot.replace("\"components\":[]", "\"requiredMeasurements\":[\"rpe\"],\"components\":[]")
            val unavailable = UnavailableOutcome(OutcomeReference("session", "rpe"), "Not recorded")
            db.executions().insert(WorkoutExecution(
                id, account.origin, account.ownerId, "session", date, required, "original",
                state = ExecutionState.paused, elapsedMs = 60_000, startedAtMs = start,
            ).withProgress(WorkoutProgress(reviewing = true, timezone = "UTC")))
            repo.saveReview(account, id, WorkoutReviewEdits(emptyMap(), "", emptyMap(),
                unavailableMeasurements = listOf(unavailable)))
            MockWebServer().use { server ->
                server.start()
                val sync = WorkoutSync(createPaideuoApi(server.url("/").toString()), repo)
                server.enqueue(ack("unconfirmed"))
                assertTrue(runCatching { sync.submit(account, id, "token") }.isFailure)
                val original = server.request().body.readUtf8()
                assertEquals(json(original), repo.read(account, id)?.progress?.syncPayload)
                server.enqueue(MockResponse().setBody("""{"revision":"confirmed","status":"completed","completion":{"unavailableMeasurements":[${unavailable.wire()}]},"componentResults":[]}"""))
                sync.submit(account, id, "token")
                assertEquals(original, server.request().body.readUtf8())
                assertEquals(listOf(unavailable), repo.read(account, id)?.progress?.unavailableMeasurements)
                repo.beginReview(account, id)
                repo.saveReview(account, id, WorkoutReviewEdits(emptyMap(), "", emptyMap(),
                    unavailableMeasurements = emptyList()))
                server.enqueue(ack("undo"))
                sync.submit(account, id, "token")
                val edit = json(server.request().body.readUtf8())
                assertEquals("edit-completion", edit.string("action"))
                assertEquals("[]", edit.getValue("completion").jsonObject.getValue("unavailableMeasurements").toString())
                assertEquals(emptyList<UnavailableOutcome>(), repo.read(account, id)?.progress?.unavailableMeasurements)
                assertNull(repo.read(account, id)?.progress?.syncPayload)
            }
        }
    }

    @Test
    fun lifecycleAckMustConfirmExplicitOutcomeAndRetryExactPayload() = runBlocking {
        database().useDatabase { db ->
            val repo = ExecutionRepository(db, clock)
            val withComponent = snapshot.replace("\"components\":[]", """ "components":[{"key":"pull","name":"Pull up","instructions":"","durationMin":null}]""")
            val modified = ComponentOutcome.declare(ComponentOutcomeStatus.Modified, start + 60_000, "Changed grip")
            db.executions().insert(WorkoutExecution(
                id, account.origin, account.ownerId, "session", date, withComponent, "original",
                state = ExecutionState.paused, elapsedMs = 60_000, startedAtMs = start,
            ).withProgress(WorkoutProgress(reviewing = true, timezone = "UTC")))
            repo.saveReview(account, id, WorkoutReviewEdits(mapOf(0 to ComponentProgress(
                status = ComponentStatus.Complete, outcome = modified, notes = "Actuals retained",
            )), "", emptyMap()))
            MockWebServer().use { server ->
                server.start()
                val sync = WorkoutSync(createPaideuoApi(server.url("/").toString()), repo)
                server.enqueue(ack("missing-outcome"))
                assertTrue(runCatching { sync.submit(account, id, "token") }.isFailure)
                val original = server.request().body.readUtf8()
                val sent = json(original)
                assertEquals(sent, repo.read(account, id)?.progress?.syncPayload)
                val outcomes = sent.getValue("componentExecutions")
                assertEquals("modified", (outcomes as kotlinx.serialization.json.JsonArray).single().jsonObject.string("status"))
                assertTrue(!componentOutcomesConfirmed(sent, json("""{"componentExecutions":[{"componentKey":"pull","status":"skipped","resolvedAt":1}]}""")))
                server.enqueue(MockResponse().setBody("""{"revision":"confirmed","status":"completed","completion":{},"componentResults":[],"componentExecutions":$outcomes}"""))
                sync.submit(account, id, "token")
                assertEquals(original, server.request().body.readUtf8())
                assertEquals(modified, repo.read(account, id)?.progress?.component(0)?.outcome)
                assertNull(repo.read(account, id)?.progress?.syncPayload)
                repo.beginReview(account, id)
                val unresolved = ComponentOutcome.declare(ComponentOutcomeStatus.Unresolved, start + 100_000)
                repo.saveReview(account, id, WorkoutReviewEdits(mapOf(0 to ComponentProgress(
                    status = ComponentStatus.Skipped, outcome = unresolved, notes = "Actuals retained",
                )), "", emptyMap()))
                val edit = repo.prepareSync(account, id)
                assertEquals("edit-completion", edit.string("action"))
                val entry = (edit.getValue("componentExecutions") as kotlinx.serialization.json.JsonArray).single().jsonObject
                assertEquals("unresolved", entry.string("status"))
                assertEquals(kotlinx.serialization.json.JsonNull, entry["resolvedAt"])
                assertTrue("Actuals retained" in edit.toString())
            }
        }
    }

    private fun database(name: String? = null) = if (name == null) {
        Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
    } else Room.databaseBuilder(context, ScheduleDatabase::class.java, name).build()

    private suspend fun saveWorkout(db: ScheduleDatabase, repo: ExecutionRepository) {
        db.executions().insert(WorkoutExecution(
            id, account.origin, account.ownerId, "session", date, snapshot, "original",
            state = ExecutionState.paused, elapsedMs = 60_000, startedAtMs = start,
        ).withProgress(WorkoutProgress(reviewing = true, timezone = "UTC")))
        repo.saveReview(account, id,
            WorkoutReviewEdits(emptyMap(), "Saved", emptyMap(), sessionRpe = 7.0))
    }

    private fun MockWebServer.request() = checkNotNull(takeRequest(5, TimeUnit.SECONDS))

    private fun ack(revision: String) = MockResponse().setBody(
        """{"revision":"$revision","status":"completed","completion":{},"componentResults":[]}""",
    )

    private fun json(body: String): JsonObject = apiJson.parseToJsonElement(body).jsonObject
}
