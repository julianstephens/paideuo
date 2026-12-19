package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.JsonObject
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
class V2CompletionRehearsalTest {
    private val account = ExecutionAccount("http://127.0.0.1:8090", "owner")
    private val program = "program-1"
    private val item = V2PublishedExecution(
        2, "v2_published_execution", "published", program, "execution-1",
        "staging-1", "logical-1", "host-1", "2026-12-19", "UTC", 1, "unverified",
        false, false, listOf(V2PublishedMember("contribution-1", "component-1",
            "track-1", "rule-1", 1, 1, JsonObject(emptyMap()), 0, true)),
    )
    private val seal = V2PublicationSeal(item.executionId, "a".repeat(64))
    private val plan = V2PublishedExecutionEnvelope(2, "v2_published_execution_collection",
        program, false, false, "unverified", listOf(item), listOf(seal))
    private fun json(body: String, status: Int = 200) =
        MockResponse().setResponseCode(status).addHeader("Content-Type", "application/json").setBody(body)

    @Test fun rehearsalUsesSeparateNamespaceAndNeverRunsForReleaseOrHostedOrigin() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            MockWebServer().use { server ->
                server.start()
                val api = createPaideuoApi(server.url("/").toString())
                val action = V2CompletionRehearsalAction.PREPARE
                assertTrue(runCatching { V2CompletionRehearsal(api, db, false)
                    .run(account, program, "token", action) }.isFailure)
                assertTrue(runCatching { V2CompletionRehearsal(api, db, true)
                    .run(account.copy(origin = "https://paideuo.example"), program, "token", action) }.isFailure)
                assertEquals(0, server.requestCount)
                assertFalse(account == completionRehearsalAccount(account))
            }
        } finally { db.close() }
    }

    @Test fun persistedAttemptSurvivesReopenAndDiscardedAcknowledgementDrainsWithoutResubmission() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val name = "completion-rehearsal-${UUID.randomUUID()}.db"
        fun open() = Room.databaseBuilder(context, ScheduleDatabase::class.java, name).build()
        var db = open()
        try {
            MockWebServer().use { server ->
                server.start()
                val api = createPaideuoApi(server.url("/").toString())
                suspend fun run(action: V2CompletionRehearsalAction, draft: V2CompletionRehearsalDraft? = null) =
                    V2CompletionRehearsal(api, db, true).run(account, program, "token", action, draft)
                val scoped = completionRehearsalAccount(account)
                server.enqueue(json(apiJson.encodeToString(plan)))
                val prepared = checkNotNull(run(V2CompletionRehearsalAction.PREPARE).draft)
                assertEquals("GET", server.takeRequest(5, TimeUnit.SECONDS)?.method)
                val saved = run(V2CompletionRehearsalAction.SAVE, prepared)
                assertEquals(1, saved.pendingCount)
                assertEquals(1, server.requestCount)
                val original = db.v2Offline().attempts(scoped.origin, scoped.ownerId, program).single()
                assertTrue(db.v2Offline().attempts(account.origin, account.ownerId, program).isEmpty())
                db.close()
                db = open()
                val reopened = run(V2CompletionRehearsalAction.INSPECT)
                assertEquals(saved.latestPayloadDigest, reopened.latestPayloadDigest)
                assertEquals("pending", reopened.latestState)
                val a = prepared.attempt
                fun ack(status: String) = V2CompletionAck(2, "v2_completion_ack", program, a.executionId,
                    a.executionRevision, a.attemptId, a.operationId, a.snapshotHash, status, "receipt-1",
                    a.componentResults.map { V2ConfirmedComponent(it.componentKey, it.resultHash) })
                server.enqueue(json(apiJson.encodeToString(plan)))
                server.enqueue(json(apiJson.encodeToString(ack("accepted")), 201))
                val lost = run(V2CompletionRehearsalAction.DROP_ACK)
                assertTrue(lost.discardedAcknowledgement)
                assertEquals("pending", lost.latestState)
                assertEquals(original, db.v2Offline().attempts(scoped.origin, scoped.ownerId, program).single())
                server.takeRequest(5, TimeUnit.SECONDS)
                val post = server.takeRequest(5, TimeUnit.SECONDS)!!
                assertEquals("POST", post.method)
                assertTrue(post.path!!.endsWith("/completion-rehearsal/executions/execution-1"))
                val wire = post.body.readUtf8()
                assertEquals(a, apiJson.decodeFromString<V2CompletionAttempt>(wire))
                assertEquals(apiJson.parseToJsonElement(original.payloadJson), apiJson.parseToJsonElement(wire))
                fun preview(pending: Boolean) = V2ReceiptParityPreview(2, "v2_receipt_parity_preview",
                    program, account.ownerId, listOf(V2ReceiptParityAttemptResult(a.executionId, a.attemptId,
                        a.operationId, if (pending) "pending" else "acknowledged",
                        if (pending) "matched_pending" else "matched_acknowledged", "receipt-1")),
                    emptyList(), 1, 0, 0, 0, 0, 0, false, false, false, false, "unverified")
                server.enqueue(json(apiJson.encodeToString(preview(true))))
                server.enqueue(json(apiJson.encodeToString(preview(false))))
                val drain = run(V2CompletionRehearsalAction.DRAIN)
                assertEquals(1, drain.drained)
                assertEquals("acknowledged", drain.latestState)
                assertEquals(saved.latestPayloadDigest, drain.latestPayloadDigest)
                repeat(2) {
                    val request = server.takeRequest(5, TimeUnit.SECONDS)!!
                    assertTrue(request.path!!.endsWith("/completion-rehearsal/receipt-parity"))
                }
                val acknowledged = original.copy(state = "acknowledged", receiptId = "receipt-1")
                assertEquals(acknowledged, db.v2Offline().attempts(scoped.origin, scoped.ownerId, program).single())
                repeat(2) { server.enqueue(json(apiJson.encodeToString(preview(false)))) }
                assertEquals(0, run(V2CompletionRehearsalAction.DRAIN).drained)
                repeat(2) { server.takeRequest(5, TimeUnit.SECONDS) }
                server.enqueue(json(apiJson.encodeToString(plan)))
                server.enqueue(json(apiJson.encodeToString(ack("replayed"))))
                assertEquals("replayed", run(V2CompletionRehearsalAction.SUBMIT).ackStatus)
                server.takeRequest(5, TimeUnit.SECONDS)
                assertEquals(wire, server.takeRequest(5, TimeUnit.SECONDS)!!.body.readUtf8())
                assertEquals(acknowledged, db.v2Offline().attempts(scoped.origin, scoped.ownerId, program).single())
            }
        } finally {
            db.close()
            context.deleteDatabase(name)
        }
    }
}
