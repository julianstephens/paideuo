package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class V2ReconciliationReaderTest {
    private val account = ExecutionAccount("https://example.test", "owner")
    private val program = "program-1"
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
    private val attempt = V2CompletionAttempt(
        schemaVersion=2,kind="v2_completion_attempt",
        programId="program-1",executionId="exec-1",
        logicalKey="v2-host:climb:1",executionRevision=1,
        attemptId="attempt-1",operationId="operation-1",
        state="finished",snapshotHash="a".repeat(64),
        finishedAt="2027-01-06T20:00:00Z",elapsedMs=1000,
        componentResults=listOf(V2ComponentResultEvidence(
            componentKey="v2-member:climb:1",contributionIdentity="climb:1",
            resultHash="b".repeat(64))),
    )
    private fun response(body: String) = MockResponse().setResponseCode(200)
        .addHeader("Content-Type","application/json").setBody(body)

    private fun diagnostics(ready: Boolean = false) = """
      {
        "schemaVersion":2,"kind":"v2_device_reconciliation_diagnostics",
        "programId":"program-1","publicationHash":"${"a".repeat(64)}",
        "declaredDeviceCount":1,"reportedDeviceCount":1,
        "missingDeviceKeys":[],"unknownReportKeys":[],"staleDeviceKeys":[],
        "pendingAttemptCount":0,"unreceiptedEvidence":[],
        "issues":[{"code":"complete_device_enrollment_cannot_be_inferred"}],
        "ready":$ready,"executionEnabled":false,"completionEnabled":false,
        "enrolledDeviceSetVerified":false,"offlineSyncAuthority":"unverified"
      }
    """.trimIndent()

    private fun inventory(key: String) = """
      {
        "schemaVersion":2,"kind":"v2_provisional_device_inventory",
        "programId":"program-1","declaredDeviceCount":1,
        "unreportedDeclaredDeviceCount":0,"unknownReportKeys":[],
        "devices":[{"deviceKey":"$key","label":"Android",
          "declarationId":"d1","reported":true,"lastReportedSequence":1,
          "verified":false,"canExecute":false}],
        "ready":false,"enrolledDeviceSetVerified":false,
        "executionEnabled":false,"completionEnabled":false,
        "offlineSyncAuthority":"unverified"
      }
    """.trimIndent()

    private fun snapshot(key: String, ready: Boolean = false) = """
      {"schemaVersion":2,"kind":"v2_device_reconciliation_snapshot",
       "programId":"program-1","inventory":${inventory(key)},
       "diagnostics":${diagnostics(ready)},
       "ready":false,"executionEnabled":false,"completionEnabled":false,
       "enrolledDeviceSetVerified":false,"offlineSyncAuthority":"unverified"}
    """.trimIndent()

    @Test
    fun locallyPendingEvidenceRemainsVisibleWhenServerReportsZero() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val dir = File(context.noBackupFilesDir,"reconciliation-${UUID.randomUUID()}")
        val database = Room.inMemoryDatabaseBuilder(
            context, ScheduleDatabase::class.java,
        ).build()
        try {
            val journal = V2OfflineRepository(database)
            journal.stage(account,published,attempt,100L)
            val identity = V2InstallationIdentity(dir)
            MockWebServer().use { server ->
                server.start()
                server.enqueue(response(snapshot(identity.deviceKey())))
                val reader = V2ReconciliationReader(
                    createPaideuoApi(server.url("/").toString()),
                    journal,identity,
                )
                val review = reader.inspect(account,program,"token")
                assertTrue(review.currentDeviceDeclared)
                assertTrue(review.currentDeviceHasKnownReport)
                assertEquals(listOf("exec-1:attempt-1"),review.locallyPendingAttemptIds)
                assertEquals(0,review.serverPendingAttemptCount)
                assertFalse(review.safeToCutover)
                assertEquals(1,journal.pending(account,program).size)
                val first = server.takeRequest(5,TimeUnit.SECONDS)!!
                assertTrue(first.path!!.endsWith("/program-1/v2/devices/reconciliation/snapshot"))
                assertEquals(1, server.requestCount)
                assertEquals("token",first.getHeader("Authorization"))
            }
        } finally {
            database.close()
            dir.deleteRecursively()
        }
    }

    @Test
    fun forgedServerReadinessFailsBeforeLocalEvidenceIsTouched() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val dir = File(context.noBackupFilesDir,"reconciliation-${UUID.randomUUID()}")
        val database = Room.inMemoryDatabaseBuilder(
            context, ScheduleDatabase::class.java,
        ).build()
        try {
            val journal = V2OfflineRepository(database)
            journal.stage(account,published,attempt,100L)
            MockWebServer().use { server ->
                server.start()
                server.enqueue(response(snapshot(V2InstallationIdentity(dir).deviceKey(), ready=true)))
                val reader = V2ReconciliationReader(
                    createPaideuoApi(server.url("/").toString()),
                    journal,V2InstallationIdentity(dir),
                )
                assertTrue(runCatching {
                    reader.inspect(account,program,"token")
                }.isFailure)
                assertEquals(1,server.requestCount)
                assertEquals(1,journal.pending(account,program).size)
            }
        } finally {
            database.close()
            dir.deleteRecursively()
        }
    }
}
