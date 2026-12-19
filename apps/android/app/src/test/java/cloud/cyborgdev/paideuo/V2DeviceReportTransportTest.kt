package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import okhttp3.OkHttpClient
import okhttp3.MediaType.Companion.toMediaType
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class V2DeviceReportTransportTest {
    private val account = ExecutionAccount("https://paideuo.example", "owner-a")
    private val programId = "program-1"
    private val publishedHash = "a".repeat(64)

    private fun preflight(hash: String = publishedHash, program: String = programId) =
        MockResponse().setResponseCode(200).setBody("""
        {
          "schemaVersion":2,"kind":"v2_device_cutover_preflight",
          "programId":"$program","publicationHash":"$hash",
          "reportedDeviceCount":0,"devices":[],"ready":false,
          "executionEnabled":false,"completionEnabled":false,
          "offlineSyncAuthority":"unverified","enrolledDeviceSetVerified":false
        }
        """.trimIndent()).addHeader("Content-Type","application/json")

    private fun receipt(
        operation: String, sequence: Int, queueHash: String = v2QueueHash(emptyList()),
        receiptId: String = "server-receipt-$sequence",
    ) = MockResponse().setResponseCode(201).setBody("""
        {
          "schemaVersion":2,"kind":"v2_device_queue_receipt",
          "programId":"$programId","deviceKey":"device-1","sequence":$sequence,
          "operationId":"$operation","publicationHash":"$publishedHash",
          "queueHash":"$queueHash","pendingCount":0,
          "receiptId":"$receiptId","replayed":false,
          "ready":false,"offlineSyncAuthority":"unverified"
        }
        """.trimIndent()).addHeader("Content-Type","application/json")

    private suspend fun withDatabase(block: suspend (V2OfflineRepository) -> Unit) {
        val db = Room.inMemoryDatabaseBuilder(
            ApplicationProvider.getApplicationContext<Context>(),
            ScheduleDatabase::class.java,
        ).build()
        try { block(V2OfflineRepository(db)) } finally { db.close() }
    }

    @Test
    fun retriesExactStoredPostAfterNetworkDisconnectAndThenAdvancesSequence() = runBlocking {
        withDatabase { journal ->
            MockWebServer().use { server ->
                server.start()
                // Disable transparent OkHttp POST retries for this test only:
                // otherwise the next queued mock preflight can be consumed by an
                // implicit replay before the explicit transport retry begins.
                val api = Retrofit.Builder()
                    .baseUrl(server.url("/"))
                    .client(OkHttpClient.Builder().retryOnConnectionFailure(false).build())
                    .addConverterFactory(apiJson.asConverterFactory("application/json".toMediaType()))
                    .build()
                    .create(PaideuoApi::class.java)
                var operations = 0
                val transport = V2DeviceReportTransport(api, journal) {
                    "operation-${++operations}"
                }
                server.enqueue(preflight())
                server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
                val failure = runCatching {
                    transport.report(account, programId, "device-1", "token")
                }.exceptionOrNull()
                assertNotNull(failure)
                val firstGet = server.takeRequest(5,TimeUnit.SECONDS)
                assertEquals("GET",firstGet?.method)
                val firstPost = server.takeRequest(5,TimeUnit.SECONDS)
                assertEquals("POST",firstPost?.method)
                val firstBody = firstPost!!.body.readUtf8()
                assertEquals(apiJson.parseToJsonElement("""
                    {"schemaVersion":2,"kind":"v2_device_queue_observation",
                     "deviceKey":"device-1","operationId":"operation-1","sequence":1,
                     "publicationHash":"$publishedHash","pendingAttemptIds":[],"pendingCount":0,
                     "queueHash":"${v2QueueHash(emptyList())}"}
                """.trimIndent()), apiJson.parseToJsonElement(firstBody))
                server.enqueue(preflight())
                server.enqueue(receipt("operation-1",1))
                val accepted = transport.report(account,programId,"device-1","token")
                assertEquals("operation-1",accepted.operationId)
                assertEquals(1,accepted.sequence)
                server.takeRequest(5,TimeUnit.SECONDS) // Preflight
                val secondPost = server.takeRequest(5,TimeUnit.SECONDS)
                assertEquals(firstBody,secondPost?.body?.readUtf8())
                server.enqueue(preflight())
                server.enqueue(receipt("operation-3",2))
                val next = transport.report(account,programId,"device-1","token")
                assertEquals(2,next.sequence)
                assertEquals("operation-3",next.operationId)
                assertFalse(next.ready)
                assertEquals("unverified",next.offlineSyncAuthority)
            }
        }
    }

    @Test
    fun explicitPrepareAndSavedReplayNeverCreatesAnotherObservation() = runBlocking {
        withDatabase { journal ->
            MockWebServer().use { server ->
                server.start()
                var operations = 0
                val transport = V2DeviceReportTransport(
                    createPaideuoApi(server.url("/").toString()), journal,
                ) { "operation-${++operations}" }
                assertTrue(runCatching {
                    transport.submitSaved(account,programId,"device-1","token")
                }.isFailure)
                assertEquals(0,server.requestCount)
                server.enqueue(preflight())
                val prepared = transport.prepare(account,programId,"device-1","token")
                assertEquals(1,prepared.sequence)
                assertEquals(prepared,journal.savedObservation(account,programId,"device-1"))
                assertEquals("GET",server.takeRequest(5,TimeUnit.SECONDS)?.method)
                server.enqueue(MockResponse().setResponseCode(503))
                assertTrue(runCatching {
                    transport.submitSaved(account,programId,"device-1","token")
                }.isFailure)
                val first = server.takeRequest(5,TimeUnit.SECONDS)!!
                assertEquals("POST",first.method)
                val body = first.body.readUtf8()
                assertEquals(prepared,journal.savedObservation(account,programId,"device-1"))
                repeat(2) {
                    server.enqueue(receipt("operation-1",1))
                    val response = transport.submitSaved(account,programId,"device-1","token")
                    assertEquals("server-receipt-1",response.receiptId)
                    val post = server.takeRequest(5,TimeUnit.SECONDS)!!
                    assertEquals("POST",post.method)
                    assertEquals(body,post.body.readUtf8())
                }
                assertEquals(1,operations)
                server.enqueue(preflight())
                assertEquals(2,transport.prepare(account,programId,"device-1","token").sequence)
                assertEquals(5,server.requestCount)
            }
        }
    }

    @Test
    fun rehearsalIsDebugAndExactLoopbackOnly() {
        assertTrue(isV2DeviceRehearsalAllowed(true,"http://127.0.0.1:8090"))
        assertTrue(isV2DeviceRehearsalAllowed(true,"http://10.0.2.2:8090"))
        assertFalse(isV2DeviceRehearsalAllowed(false,"http://127.0.0.1:8090"))
        assertFalse(isV2DeviceRehearsalAllowed(true,"https://paideuo.cyborgdev.cloud"))
        assertFalse(isV2DeviceRehearsalAllowed(true,"http://127.0.0.1:8091"))
    }

    @Test
    fun mismatchedServerReceiptDoesNotAdvanceLocalReport() = runBlocking {
        withDatabase { journal ->
            MockWebServer().use { server ->
                server.start()
                val transport = V2DeviceReportTransport(
                    createPaideuoApi(server.url("/").toString()), journal,
                ) { "operation-a" }
                server.enqueue(preflight())
                server.enqueue(receipt("foreign-operation",1))
                assertTrue(runCatching {
                    transport.report(account,programId,"device-1","token")
                }.isFailure)
                server.takeRequest(5,TimeUnit.SECONDS)
                server.takeRequest(5,TimeUnit.SECONDS)
                server.enqueue(preflight())
                server.enqueue(receipt("operation-a",1))
                assertEquals(1,transport.report(account,programId,"device-1","token").sequence)
            }
        }
    }

    @Test
    fun changedPublicationDoesNotEraseInFlightQueueReport() = runBlocking {
        withDatabase { journal ->
            MockWebServer().use { server ->
                server.start()
                val transport = V2DeviceReportTransport(
                    createPaideuoApi(server.url("/").toString()), journal,
                ) { UUID.randomUUID().toString() }
                server.enqueue(preflight())
                server.enqueue(MockResponse().setResponseCode(503))
                assertTrue(runCatching {
                    transport.report(account,programId,"device-1","token")
                }.isFailure)
                server.takeRequest(5,TimeUnit.SECONDS)
                val original=server.takeRequest(5,TimeUnit.SECONDS)!!.body.readUtf8()
                val sent=apiJson.decodeFromString<V2DeviceQueueObservation>(original)
                server.enqueue(preflight(hash="b".repeat(64)))
                server.enqueue(MockResponse().setResponseCode(409))
                assertTrue(runCatching {
                    transport.report(account,programId,"device-1","token")
                }.isFailure)
                server.takeRequest(5,TimeUnit.SECONDS)
                assertEquals(original,server.takeRequest(5,TimeUnit.SECONDS)!!.body.readUtf8())
                // The old observation may only be recovered as an exact durable replay.
                server.enqueue(preflight(hash="b".repeat(64)))
                server.enqueue(receipt(sent.operationId,1))
                val recovered=transport.report(account,programId,"device-1","token")
                assertEquals(sent.operationId,recovered.operationId)
                assertEquals(publishedHash,recovered.publicationHash)
                assertEquals(1,recovered.sequence)
                assertEquals(6,server.requestCount)
            }
        }
    }
}

