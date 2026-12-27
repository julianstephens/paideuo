package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import retrofit2.HttpException

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RecoveryEvidenceTest {
    private val account = ExecutionAccount("https://example.test", "athlete")
    private val day = ScheduleDay(account.origin, account.ownerId, "2027-01-05")
    private val key = "a".repeat(64)
    private val hash = "b".repeat(64)
    private val activity = RecoveryActivity("recovery:" + "c".repeat(64), "Easy walk", 15)
    private val snapshot = RecoverySnapshot(1, key, hash, day.date, "Recovery", "Easy movement",
        listOf(activity), emptyList(), "program", "cycle", 1, "UTC", "rest", true,
        RecoveryProtocolReference("protocol", 1, "d".repeat(64)))
    private val assignment = RecoveryAssignment("assigned", key, hash, snapshot.title)
    private val rest = V2RestDay(day.date, 1, 9, "Base", true, assignment)

    private fun response(body: String, code: Int = 200) =
        MockResponse().setHeader("Content-Type", "application/json").setResponseCode(code).setBody(body)

    private fun receipt(request: RecoveryLogRequest, snap: RecoverySnapshot = snapshot) =
        RecoveryLogReceipt(1, request.occurrenceKey, request.snapshotHash, request.date, request.expectedVersion + 1,
            request.operationId, 1800000000000L, snap, request.activities, request.notes, "e".repeat(64))

    @Test fun exactPendingOperationSurvivesRestartAndAmbiguousReceipt() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val name = "recovery-" + UUID.randomUUID()
        fun open() = Room.databaseBuilder(context, ScheduleDatabase::class.java, name).build()
        var db = open()
        try {
            MockWebServer().use { server ->
                val api = createPaideuoApi(server.url("/").toString())
                var repo = RecoveryRepository(db, api)
                repo.cacheDay(day, rest, listOf(assignment))
                repo.cacheSnapshot(account, snapshot, null)
                repo.edit(account, key) { it.copy(timer = RecoveryTimer(activity.componentKey, 1000, 7)) }
                db.close()
                db = open()
                repo = RecoveryRepository(db, api)
                val timer = checkNotNull(repo.day(day).entries.single().draft?.timer)
                assertEquals(21, timer.seconds(ExecutionTime(100, 22000, 7)))
                assertNull(timer.seconds(ExecutionTime(100, 22000, 8)))
                repo.edit(account, key) { it.copy(timer = null, capturedSeconds = mapOf(activity.componentKey to 21)) }
                try {
                    repo.stage(account, key)
                    fail("Timer capture alone must not become completion evidence")
                } catch (_: IllegalArgumentException) {}
                repo.edit(account, key) { it.copy(activities = listOf(RecoveryOutcome(activity.componentKey, "modified", 50, "Shorter walk"))) }
                repo.stage(account, key)
                val pending = checkNotNull(repo.day(day).entries.single().pending)
                assertEquals(21, pending.activities.single().actualDurationSeconds)
                repo.stage(account, key)
                assertEquals(pending, repo.day(day).entries.single().pending)
                assertTrue(repo.day(day.copy(ownerId = "other")).entries.isEmpty())
                assertTrue(repo.day(day.copy(origin = "https://other.test")).entries.isEmpty())
                assertTrue(db.workouts().readDay(day.origin, day.ownerId, day.date).isEmpty())
                // An otherwise valid receipt with a different operation cannot acknowledge.
                server.enqueue(response(apiJson.encodeToString(receipt(pending).copy(operationId = "wrong"))))
                try {
                    repo.retry(account, "token", key)
                    fail("Wrong receipt must not acknowledge")
                } catch (_: IllegalArgumentException) {}
                val first = checkNotNull(server.takeRequest(5, TimeUnit.SECONDS))
                assertEquals("/api/paideuo/calendar/recovery/logs", first.path)
                assertEquals("token", first.getHeader("Authorization"))
                val wire = first.body.readUtf8()
                db.close()
                db = open()
                repo = RecoveryRepository(db, api)
                assertEquals(pending, repo.day(day).entries.single().pending)
                server.enqueue(response(apiJson.encodeToString(receipt(pending).copy(replayed = true))))
                repo.retry(account, "token", key)
                assertEquals(wire, checkNotNull(server.takeRequest(5, TimeUnit.SECONDS)).body.readUtf8())
                val confirmed = repo.day(day).entries.single()
                assertEquals(1, confirmed.latest?.version)
                assertNull(confirmed.pending)
                assertNull(confirmed.draft)
                // Removed assignment does not erase a receipt or prohibit a correction.
                repo.cacheDay(day, null, emptyList())
                repo.edit(account, key) { it.copy(notes = "Correction") }
                repo.stage(account, key)
                assertEquals(1, repo.day(day).entries.single().pending?.expectedVersion)
                assertEquals(snapshot.snapshotHash, repo.day(day).entries.single().pending?.snapshotHash)
            }
        } finally {
            db.close()
            context.deleteDatabase(name)
        }
    }

    @Test fun conflictRetainsLocalPayloadAndRequiresExplicitDiscard() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            MockWebServer().use { server ->
                val repo = RecoveryRepository(db, createPaideuoApi(server.url("/").toString()))
                repo.cacheDay(day, rest, listOf(assignment))
                repo.cacheSnapshot(account, snapshot, null)
                repo.stage(account, key)
                val request = checkNotNull(repo.day(day).entries.single().pending)
                val remote = receipt(request.copy(operationId = "web-save", notes = "Web notes"))
                server.enqueue(response("{}", 409))
                server.enqueue(response(apiJson.encodeToString(RecoveryLogHistory(key, remote, listOf(remote)))))
                try {
                    repo.retry(account, "token", key)
                    fail("Expected conflict")
                } catch (error: HttpException) { assertEquals(409, error.code()) }
                val rejected = repo.day(day).entries.single()
                assertTrue(rejected.rejected)
                assertTrue(rejected.draftConflict)
                assertEquals(request, rejected.pending)
                assertEquals(remote, rejected.latest)
                assertTrue(repo.pending(account).isEmpty())
                repo.discard(account, key)
                val current = repo.day(day).entries.single()
                assertNull(current.pending)
                assertEquals(remote, current.latest)
                repo.edit(account, key) { it.copy(notes = "Deliberate correction") }
                repo.stage(account, key)
                val correction = checkNotNull(repo.day(day).entries.single().pending)
                assertNotEquals(request.operationId, correction.operationId)
                assertEquals(1, correction.expectedVersion)
            }
        } finally { db.close() }
    }

    @Test fun unresolvedWireHasExplicitNullAndNoOptionalFields() {
        val request = RecoveryEvidence(snapshot).request("test")
        val activity = apiJson.parseToJsonElement(apiJson.encodeToString(request)).jsonObject
            .getValue("activities").jsonArray.single().jsonObject
        assertEquals(setOf("componentKey", "status", "resolvedAt"), activity.keys)
        assertEquals("null", activity.getValue("resolvedAt").toString())
        assertFalse(RecoveryOutcome(this.activity.componentKey, "skipped", 1, actualDurationSeconds = 10).valid())
        assertFalse(receipt(request).copy(snapshotHash = "f".repeat(64)).acknowledges(request, snapshot))
    }

    @Test fun mixedCycleRecoveryDoesNotCreateRestDay() {
        val overview = ScheduleOverviewResponse(day.date, day.date, emptyList(),
            listOf(ScheduleOverviewCycle("p", "c", "Base", 9,
                listOf(ScheduleOverviewCycleDay(day.date, 1, assignment)))), emptyList(), false)
        assertEquals(listOf(assignment), overview.validate(day.date, day.date).recoveryAssignments(day.date))
        assertTrue(overview.context(day.date).restDays.isEmpty())
    }
}
