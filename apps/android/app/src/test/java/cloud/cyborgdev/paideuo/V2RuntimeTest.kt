package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonArray
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class V2RuntimeTest {
    private val account = ExecutionAccount("https://example.test", "owner")
    private val snapshot = apiJson.parseToJsonElement("""
        {"title":"Strength","sessionType":"strength","description":"","notes":"",
        "plannedDurationMin":20,"plannedIntensity":null,
        "components":[{"key":"shared","name":"Pull up","instructions":"","durationMin":null,
        "classification":"strength","targets":{"sets":1,"reps":"5"},
        "routine":{"id":"shared-routine","name":"Routine","round":1}}]}
    """.trimIndent()) as JsonObject
    private val published = V2PublishedExecution(2, "v2_published_execution", "published",
        "program", "execution", "staging", "logical", "host", "2027-01-06", "UTC", 1,
        "unverified", false, false, listOf(
            V2PublishedMember("first", "member-first", "track", "rule", 1, 1, snapshot, 0, true),
            V2PublishedMember("second", "member-second", "track", "rule", 2, 1, snapshot, 1, true),
        ))
    private val binding = V2RuntimeBinding(published, V2PublicationSeal("execution", "a".repeat(64)))

    @Test fun canonicalizesObjectsAndNumericActuals() {
        val raw = apiJson.parseToJsonElement("""{"z":[5.0,1e-7,0.000001,-0.0],"a":{"b":2.50,"a":"x"}}""")
        assertEquals("""{"a":{"a":"x","b":2.5},"z":[5,1e-7,0.000001,0]}""", canonicalV2Result(raw))
    }

    @Test fun upcomingCalendarIsAReadOnlyPreviewAndPrescriptionCanBeCopied() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            val day = ScheduleDay(account.origin, account.ownerId, "2027-01-05")
            MockWebServer().use { server ->
                val api = createPaideuoApi(server.url("/").toString())
                val overview = ScheduleOverviewResponse(
                    day.date, "2027-01-11",
                    listOf(ScheduleOverviewCard("v2-runtime:execution", "v2-runtime:program:${binding.seal.snapshotHash}",
                        published.plannedLocalDate, "program", "planned", "Strength", "strength", 20, 20,
                        "cycle", listOf(ScheduleOverviewTrack("Strength")))),
                    listOf(ScheduleOverviewCycle("program", "cycle", "Capacity", 9,
                        listOf(ScheduleOverviewCycleDay(published.plannedLocalDate, 6)))),
                    listOf(V2RestDay(day.date, 5, 9, "Capacity", true)), false,
                )
                server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setBody(apiJson.encodeToString(overview)))
                val repository = ScheduleRepository(api, db.workouts())
                val read = repository.overview(day, "token")
                val upcoming = read.upcoming(day.date)
                assertEquals(listOf("v2-runtime:execution"), upcoming.map { it.id })
                assertEquals(6, read.context(published.plannedLocalDate).workouts.single().day)
                assertEquals(9, read.context(published.plannedLocalDate).workouts.single().dayCount)
                assertTrue(read.context(day.date).restDays.single().protectedRest)
                assertEquals(1, server.requestCount)
                assertEquals("/api/paideuo/calendar/overview?start=2027-01-05&end=2027-01-11", checkNotNull(server.takeRequest(5, TimeUnit.SECONDS)).path)
                assertTrue(repository.cached(day.copy(date = published.plannedLocalDate)).isEmpty())
                // Rest-only date: no second detailed read and no fabricated binding.
                assertTrue(repository.refresh(day, "token", read).isEmpty())
                assertEquals(1, server.requestCount)
            }
            val prescription = apiJson.decodeFromString<cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot>(binding.prescriptionJson())
            assertTrue(prescription.trainingMenuCopy().contains("Pull up"))
            assertTrue(prescription.trainingMenuCopy().contains("Round 1"))
        } finally {
            db.close()
        }
    }

    @Test fun realSetRecordingSurvivesRestartAndRetriesOriginalV2HttpPayload() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val name = "runtime-${UUID.randomUUID()}"
        fun open() = Room.databaseBuilder(context, ScheduleDatabase::class.java, name).build()
        var now = 1_800_000_000_000L
        val clock = ExecutionClock { ExecutionTime(now, now, 1) }
        var db = open()
        try {
            val day = ScheduleDay(account.origin, account.ownerId, published.plannedLocalDate)
            MockWebServer().use { server ->
                val api = createPaideuoApi(server.url("/").toString())
                fun respond(json: String) = server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setBody(json))
                val overview = ScheduleOverviewResponse(day.date, "2027-01-12",
                    listOf(ScheduleOverviewCard("v2-runtime:execution", "v2-runtime:program:${binding.seal.snapshotHash}",
                        day.date, "program", "planned", "Strength", "strength", 20, 20, null, emptyList())),
                    emptyList(), emptyList(), false)
                respond(apiJson.encodeToString(overview))
                respond("""[{"id":"v2-runtime:execution","scheduledDate":"${day.date}","originalDate":"${day.date}",
                    "timezone":"UTC","manuallyMoved":false,"programId":"program","programName":"Native",
                    "status":"planned","revision":"v2-runtime:program:${binding.seal.snapshotHash}",
                    "completion":null,"componentResults":[],"sessionLoad":null,"prescription":${binding.prescriptionJson()}}]""")
                respond(apiJson.encodeToString(V2RuntimeAccess("program", true, emptyList())))
                respond(apiJson.encodeToString(V2PublishedExecutionEnvelope(2, "v2_published_execution_collection",
                    "program", false, false, "unverified", listOf(published), listOf(binding.seal))))
                val repository = ScheduleRepository(api, db.workouts())
                val read = repository.overview(day, "token")
                assertTrue(repository.cached(day).isEmpty())
                val downloaded = repository.refresh(day, "token", read)
                assertTrue(read.matchesDay(day.date, downloaded))
                assertFalse(read.matchesDay(day.date, downloaded.map { it.copy(revision = "moved") }))
                assertEquals(4, server.requestCount)
                assertEquals("/api/paideuo/calendar/overview?start=${day.date}&end=2027-01-12", checkNotNull(server.takeRequest(5, TimeUnit.SECONDS)).path)
                assertEquals("/api/paideuo/calendar?start=${day.date}&end=${day.date}", checkNotNull(server.takeRequest(5, TimeUnit.SECONDS)).path)
            }
            db.close()
            db = open()
            var repository = ExecutionRepository(db, clock)
            val cached = db.workouts().readDay(day.origin, day.ownerId, day.date).single()
            assertEquals(binding, cached.downloadedV2Binding())
            assertTrue(cached.canStartFromCache())
            assertFalse(cached.copy(v2BindingJson = null).canStartFromCache())
            assertFalse(cached.copy(revision = "v2-runtime:program:wrong").canStartFromCache())
            assertFalse(cached.copy(status = "completed").canStartFromCache())
            assertTrue(runCatching { cached.copy(v2BindingJson = null).downloadedV2Binding() }.isFailure)
            assertTrue(runCatching { cached.copy(revision = "v2-runtime:program:wrong").downloadedV2Binding() }.isFailure)
            val draft = repository.openV2(account, cached.downloadedV2Binding())
            assertEquals(listOf("v2-component:0","v2-component:1"), draft.prescription.components.map { it.key })
            assertEquals(draft.id, repository.openV2(account, binding).id)
            repository.transition(account, draft.id, ExecutionState.active)
            repository.startSection(account, draft.id, "routine-timer",
                SectionTarget.Routine("v2-routine:0:shared-routine", 1), "Routine · Round 1")
            now += 1000
            repository.recordSet(account, draft.id, 0, 0, StrengthSet(15.0, "lb", "5", 7.0))
            now += 1000
            repository.recordSet(account, draft.id, 1, 0, StrengthSet(20.0, "lb", "4", 8.0))
            now += 1000
            repository.beginReview(account, draft.id)
            val reviewing = checkNotNull(repository.read(account, draft.id))
            val declared = reviewing.progress.components.mapValues { (position, result) ->
                val outcome = if (position == 0) ComponentOutcome.declare(ComponentOutcomeStatus.Modified, now, "Changed load")
                    else ComponentOutcome.declare(ComponentOutcomeStatus.Skipped, now, "Stopped early")
                result.copy(status = outcome.status.legacyStatus, outcome = outcome)
            }
            repository.saveV2Review(account, draft.id, WorkoutReviewEdits(declared,
                "Recorded two real sets", emptyMap(), sessionRpe = 8.0))
            val staged = db.v2Offline().attempts(account.origin, account.ownerId, published.programId).single()
            val attempt = apiJson.decodeFromString<V2CompletionAttempt>(staged.payloadJson)
            assertEquals("pending", staged.state)
            val localFinished = checkNotNull(repository.read(account, draft.id))
            val pendingSchedule = ScheduleState(date = java.time.LocalDate.parse(day.date), workouts = listOf(cached), offline = true)
            assertEquals(NativeTodayState.Completion(localFinished),
                nativeTodayState(pendingSchedule, pendingSchedule.todaySummary(null, listOf(localFinished)), listOf(localFinished), true))
            assertEquals(listOf("member-first","member-second"), attempt.componentResults.map { it.componentKey })
            attempt.componentResults.forEachIndexed { i, evidence ->
                val member = checkNotNull(evidence.result)
                val component = (member["components"] as JsonArray).single() as JsonObject
                assertEquals("shared", component.string("componentKey"))
                assertEquals(if (i == 0) "completed" else "skipped", component.string("status"))
                assertEquals(declared[i]?.outcome?.wire(), component["execution"])
                val actual = component["actual"] as JsonObject
                val set = (actual["strengthSets"] as JsonArray).single() as JsonObject
                assertEquals(if (i == 0) "5" else "4", set.string("reps"))
                val timing = (member["completion"] as JsonObject)["timing"] as JsonObject
                val section = (timing["sections"] as JsonArray).single() as JsonObject
                val target = section["target"] as JsonObject
                assertEquals(if (i == 0) "routine" else "component", target.string("kind"))
                assertEquals(if (i == 0) "shared-routine" else "shared", target.string(if (i == 0) "id" else "key"))
                assertEquals(evidence.resultHash, v2ResultDigest(member))
            }
            db.close()
            db = open()
            repository = ExecutionRepository(db, clock)
            assertEquals(staged, repository.stageV2(account, draft.id))
            MockWebServer().use { server ->
                server.start()
                val sync = V2RuntimeSync(createPaideuoApi(server.url("/").toString()), repository)
                fun ack(status: String, receipt: String?) = V2CompletionAck(2,"v2_completion_ack",
                    attempt.programId,attempt.executionId,attempt.executionRevision,attempt.attemptId,
                    attempt.operationId,attempt.snapshotHash,status,receipt,
                    attempt.componentResults.map { V2ConfirmedComponent(it.componentKey,it.resultHash) })
                fun response(value: V2CompletionAck) = MockResponse().setResponseCode(200)
                    .addHeader("Content-Type","application/json").setBody(apiJson.encodeToString(value))
                server.enqueue(response(ack("accepted",null)))
                assertTrue(runCatching { sync.submit(account,draft.id,"token") }.isFailure)
                val first = checkNotNull(server.takeRequest(5,TimeUnit.SECONDS))
                assertEquals("/api/paideuo/programs/program/v2/executions/execution/completion",first.path)
                assertEquals("POST",first.method)
                assertEquals(apiJson.parseToJsonElement(staged.payloadJson),apiJson.parseToJsonElement(first.body.readUtf8()))
                assertEquals(staged, repository.stageV2(account,draft.id))
                assertEquals(ExecutionState.finished, repository.read(account,draft.id)?.state)
                server.enqueue(response(ack("replayed","receipt")))
                sync.submit(account,draft.id,"token")
                val second=checkNotNull(server.takeRequest(5,TimeUnit.SECONDS))
                assertEquals(apiJson.parseToJsonElement(staged.payloadJson),apiJson.parseToJsonElement(second.body.readUtf8()))
                val accepted = checkNotNull(repository.read(account,draft.id))
                assertEquals(ExecutionState.synced, accepted.state)
                assertEquals("receipt", accepted.progress.v2ReceiptId)
                assertEquals(now, accepted.progress.v2AcknowledgedAtMs)
                assertEquals("receipt",db.v2Offline().attempts(account.origin,account.ownerId,published.programId).single().receiptId)
                assertEquals(2,server.requestCount)
            }
            Unit
        } finally { db.close(); context.deleteDatabase(name) }
    }
}
