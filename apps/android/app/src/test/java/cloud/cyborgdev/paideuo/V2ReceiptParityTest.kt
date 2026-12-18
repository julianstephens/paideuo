package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class V2ReceiptParityTest {
    private val account = ExecutionAccount("https://example.test","owner")
    private val program = "program-1"
    private val payload = JsonObject(mapOf("attemptId" to JsonPrimitive("attempt")))
    private fun request() = V2ReceiptParityRequest(2,"v2_receipt_parity_request",
        listOf(V2ReceiptParityAttempt("exec","attempt","op","pending",null,payload)),
        listOf(V2ReceiptParityReport("old-key",1,"report-op",null,
            checkNotNull(storedV2ReportJson("""{"deviceKey":"old-key"}""")))),
    )
    private fun preview() = V2ReceiptParityPreview(
        2,"v2_receipt_parity_preview",program,account.ownerId,
        listOf(V2ReceiptParityAttemptResult("exec","attempt","op","pending","matched_pending","receipt")),
        listOf(V2ReceiptParityReportResult("old-key",1,"report-op","matched_pending","report-receipt")),
        1,0,0,1,0,0,false,false,false,false,"unverified",
    )

    @Test
    fun responseCannotOmitRowsSubstituteIdentitiesOrGrantAuthority() {
        val expected=request()
        val response=preview()
        verifyV2ReceiptParity(account,program,expected,response)
        listOf(
            response.copy(ownerId="foreign"),
            response.copy(completionEnabled=true),
            response.copy(results=emptyList()),
            response.copy(reportResults=emptyList()),
            response.copy(results=listOf(response.results.single().copy(attemptId="foreign"))),
            response.copy(results=listOf(response.results.single().copy(status="matched_acknowledged"))),
            response.copy(serverReceiptCount=0),
            response.copy(unverifiableServerReportCount=1),
        ).forEach { invalid ->
            assertThrows(IllegalArgumentException::class.java) {
                verifyV2ReceiptParity(account,program,expected,invalid)
            }
        }
    }

    @Test
    fun reportDefaultsAreReconstructedWithoutOverwritingContradictoryFields() {
        val old=storedV2ReportJson("""{"deviceKey":"old-key"}""")!!
        assertEquals(JsonPrimitive(2),old["schemaVersion"])
        assertEquals(JsonPrimitive("v2_device_queue_observation"),old["kind"])
        val invalid=storedV2ReportJson("""{"schemaVersion":1,"kind":"wrong"}""")!!
        assertEquals(JsonPrimitive(1),invalid["schemaVersion"])
        assertEquals(JsonPrimitive("wrong"),invalid["kind"])
        assertNull(storedV2ReportJson("not json"))
    }

    @Test
    fun exactPreviewDoesNotAcknowledgeOrDeleteAnyRoomEvidence() = runBlocking {
        val context=ApplicationProvider.getApplicationContext<Context>()
        val database=Room.inMemoryDatabaseBuilder(context,ScheduleDatabase::class.java).build()
        try {
            val dao=database.v2Offline()
            val attempt=V2OfflineAttempt(account.origin,account.ownerId,program,"exec","attempt","op",
                payload.toString(),createdAtMs=1)
            val report=V2OfflineQueueReport(account.origin,account.ownerId,program,"old-key",1,"report-op",
                "a".repeat(64),"""{"deviceKey":"old-key"}""")
            dao.insert(attempt)
            dao.insert(report)
            dao.insert(attempt.copy(ownerId="foreign"))
            dao.insert(report.copy(programId="other-program"))
            MockWebServer().use { server ->
                server.start()
                server.enqueue(MockResponse().setResponseCode(200).addHeader("Content-Type","application/json")
                    .setBody(apiJson.encodeToString(preview())))
                val reader=V2ReceiptParityReader(database,createPaideuoApi(server.url("/").toString()))
                val result=reader.inspect(account,program,"token")
                assertFalse(result.ready)
                assertEquals("matched_pending",result.results.single().status)
                val sent=server.takeRequest(5,TimeUnit.SECONDS)!!
                assertTrue(sent.path!!.endsWith("/program-1/v2/receipt-parity/preview"))
                assertEquals("token",sent.getHeader("Authorization"))
                val body=apiJson.decodeFromString<V2ReceiptParityRequest>(sent.body.readUtf8())
                assertEquals(request(),body)
                assertEquals(listOf(attempt),dao.attempts(account.origin,account.ownerId,program))
                assertEquals(report,dao.latestReport(account.origin,account.ownerId,program,"old-key"))
                assertEquals(2,dao.accountReports(account.origin,account.ownerId).size)
            }
        } finally {
            database.close()
        }
    }
}
