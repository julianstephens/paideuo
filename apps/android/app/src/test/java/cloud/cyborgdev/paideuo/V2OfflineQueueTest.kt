package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class V2OfflineQueueTest {
    private val account = ExecutionAccount("https://example.test", "owner-a")
    private val published = apiJson.decodeFromString<V2PublishedExecution>("""
      {
        "schemaVersion":2,"kind":"v2_published_execution","state":"published",
        "programId":"program-1","executionId":"exec-1","stagingId":"stage-1",
        "logicalKey":"v2-host:climb:1","hostIdentity":"climb:1",
        "plannedLocalDate":"2027-01-06","timezone":"America/New_York",
        "revision":1,"offlineSyncAuthority":"unverified",
        "executionEnabled":false,"completionEnabled":false,
        "members":[{
          "contributionIdentity":"climb:1","componentKey":"v2-member:climb:1",
          "trackKey":"primary","sourceRuleKey":"climb","recurrenceOrdinal":1,
          "prescriptionVersion":2,"prescriptionSnapshot":{"title":"Climbing"},
          "order":0,"required":true
        }]
      }
    """.trimIndent())
    private fun attempt(
        id: String = "attempt-1",
        operation: String = "complete-1",
    ) = V2CompletionAttempt(
        schemaVersion = 2,kind = "v2_completion_attempt",
        programId = "program-1",executionId = "exec-1",
        logicalKey = "v2-host:climb:1",executionRevision = 1,
        attemptId = id,operationId = operation,state = "finished",
        snapshotHash = "a".repeat(64),finishedAt = "2027-01-06T20:00:00Z",
        elapsedMs = 1000,
        componentResults = listOf(V2ComponentResultEvidence(
            componentKey = "v2-member:climb:1",
            contributionIdentity = "climb:1",resultHash = "b".repeat(64))),
    )
    private fun ack(id: String = "attempt-1", receipt: String = "receipt-1") =
        V2CompletionAck(
            schemaVersion = 2,kind = "v2_completion_ack",
            programId = "program-1",executionId = "exec-1",
            executionRevision = 1,attemptId = id,operationId = "complete-1",
            snapshotHash = "a".repeat(64),status = "accepted",
            receiptId = receipt,confirmedComponents = listOf(
                V2ConfirmedComponent("v2-member:climb:1","b".repeat(64))),
        )

    @Test
    fun stagesImmutableAttemptAndKeepsAcknowledgedEvidence() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            val repository = V2OfflineRepository(db)
            val first = repository.stage(account, published, attempt(), 1)
            assertEquals(first, repository.stage(account, published, attempt(), 2))
            assertEquals(1, repository.pending(account, "program-1").size)
            val saved = repository.acknowledge(account,published,"attempt-1",ack())
            assertEquals("acknowledged",saved.state)
            assertEquals("receipt-1",saved.receiptId)
            assertTrue(repository.pending(account,"program-1").isEmpty())
            assertEquals(1,db.v2Offline().attempts(
                account.origin,account.ownerId,"program-1").size)
            assertEquals(saved,repository.acknowledge(account,published,"attempt-1",ack()))
        } finally { db.close() }
    }

    @Test
    fun duplicateOperationsAndIncompleteReceiptsCannotDropLocalEvidence() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            val repository = V2OfflineRepository(db)
            repository.stage(account,published,attempt(),1)
            assertThrows(IllegalArgumentException::class.java) {
                runBlocking { repository.stage(account,published,
                    attempt(id="attempt-2",operation="complete-1"),2) }
            }
            assertThrows(IllegalArgumentException::class.java) {
                runBlocking { repository.acknowledge(account,published,"attempt-1",
                    ack().copy(confirmedComponents=emptyList())) }
            }
            assertEquals(1,repository.pending(account,"program-1").size)
            val otherAccount = account.copy(ownerId="owner-b")
            assertTrue(repository.pending(otherAccount,"program-1").isEmpty())
            assertTrue(repository.pending(account.copy(origin="https://other.test"),
                "program-1").isEmpty())
        } finally { db.close() }
    }

    @Test
    fun retriesUnacknowledgedQueueReportWithoutDroppingPendingAttempts() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            val repository = V2OfflineRepository(db)
            repository.stage(account,published,attempt(),1)
            val first = repository.prepareObservation(account,"program-1","device-1",
                "a".repeat(64),"report-1")
            assertEquals(listOf("exec-1:attempt-1"),first.pendingAttemptIds)
            val retry = repository.prepareObservation(account,"program-1","device-1",
                "a".repeat(64),"another-operation")
            assertEquals(first,retry)
            assertEquals(1,retry.sequence)
            val receipt = V2DeviceQueueReceipt(
                schemaVersion=2,kind="v2_device_queue_receipt",
                programId="program-1",deviceKey="device-1",sequence=1,
                operationId="report-1",publicationHash="a".repeat(64),
                queueHash=first.queueHash,pendingCount=1,receiptId="report-receipt-1",
                replayed=false,ready=false,offlineSyncAuthority="unverified",
            )
            repository.acknowledgeObservation(account,"program-1",first,receipt)
            val next = repository.prepareObservation(account,"program-1","device-1",
                "a".repeat(64),"report-2")
            assertEquals(2,next.sequence)
            assertEquals(first.pendingAttemptIds,next.pendingAttemptIds)
            assertThrows(IllegalArgumentException::class.java) {
                runBlocking { repository.acknowledgeObservation(account,"program-1",next,
                    receipt.copy(sequence=2,operationId="report-2",
                        queueHash="f".repeat(64))) }
            }
            Unit // JUnit 4 test methods must return void, not assertThrows's exception.
        } finally { db.close() }
    }

    @Test
    fun savedAttemptsAndPendingReportSequencesSurviveDatabaseRestart() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val name = "v2-offline-restart-${java.util.UUID.randomUUID()}"
        try {
            Room.databaseBuilder(context, ScheduleDatabase::class.java, name).build().let { db ->
                try {
                    val repository = V2OfflineRepository(db)
                    repository.stage(account,published,attempt(),1)
                    val report = repository.prepareObservation(account,"program-1","device-1",
                        "a".repeat(64),"report-1")
                    assertEquals(1,report.sequence)
                } finally { db.close() }
            }
            Room.databaseBuilder(context, ScheduleDatabase::class.java, name).build().let { db ->
                try {
                    val repository = V2OfflineRepository(db)
                    assertEquals(1,repository.pending(account,"program-1").size)
                    val retry = repository.prepareObservation(account,"program-1","device-1",
                        "a".repeat(64),"new-operation")
                    assertEquals(1,retry.sequence)
                    assertEquals("report-1",retry.operationId)
                    assertEquals(listOf("exec-1:attempt-1"),retry.pendingAttemptIds)
                } finally { db.close() }
            }
        } finally { context.deleteDatabase(name) }
    }

    @Test
    fun v2JournalCannotReplaceOrClearTheV1Schedule() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            val date = ScheduleDay(account.origin,account.ownerId,"2027-01-06")
            db.workouts().replaceDay(date,listOf(CachedWorkout(
                account.origin,account.ownerId,date.date,"v1-session",0,
                "V1 workout","planned",null,null,"","")))
            V2OfflineRepository(db).stage(account,published,attempt(),1)
            assertEquals(listOf("v1-session"),db.workouts()
                .readDay(date.origin,date.ownerId,date.date).map { it.sessionId })
            assertEquals(1,V2OfflineRepository(db).pending(account,"program-1").size)
        } finally { db.close() }
    }
}
