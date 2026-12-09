package cloud.cyborgdev.paideuo

import java.io.IOException
import kotlinx.coroutines.runBlocking
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import java.time.LocalDate
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response

class LogWriteJournalTest {
    private class FakeDao : LogWriteDao {
        val items = mutableMapOf<List<String>, PendingLogWrite>()
        private fun id(origin: String, owner: String, kind: String, key: String) =
            listOf(origin, owner, kind, key)

        override suspend fun read(origin: String, owner: String, kind: String, key: String) =
            items[id(origin, owner, kind, key)]

        override suspend fun put(write: PendingLogWrite) {
            items[id(write.origin, write.ownerId, write.kind, write.key)] = write
        }

        override suspend fun update(origin: String, owner: String, kind: String, key: String, state: String, error: String?) {
            val k = id(origin, owner, kind, key)
            items[k]?.let { items[k] = it.copy(state = state, error = error) }
        }

        override suspend fun remove(origin: String, owner: String, kind: String, key: String) {
            items.remove(id(origin, owner, kind, key))
        }

        override suspend fun measurements(origin: String, owner: String) =
            items.values.filter { it.origin == origin && it.ownerId == owner && it.kind == "performance" }
                .sortedBy { it.createdAtMs }
    }

    @Test fun stagesBeforeNetworkAndRetainsExactPayloadAcrossRetries() = runBlocking {
        val dao = FakeDao()
        val journal = LogWriteJournal(dao, "https://paideuo.example")
        val first = journal.stage("owner", "performance", "operation-1", """{"reps":6}""")
        assertEquals(first, journal.read("owner", "performance", "operation-1"))
        journal.failure(first, WriteState.Pending, "Connection lost")
        assertEquals(WriteState.Pending.name, journal.read("owner", "performance", "operation-1")?.state)
        val retry = journal.stage("owner", "performance", "operation-1", first.payload)
        assertEquals(first.payload, retry.payload)
        assertEquals(first.createdAtMs, retry.createdAtMs)
        assertTrue(runCatching {
            journal.stage("owner", "performance", "operation-1", """{"reps":7}""")
        }.isFailure)
        journal.acknowledged(first)
        assertNull(journal.read("owner", "performance", "operation-1"))
    }

    @Test fun checkInNetworkRetryReusesDurablePayloadAndRequiresServerConfirmation() = runBlocking {
        val dao = FakeDao()
        val journal = LogWriteJournal(dao, "http://local")
        MockWebServer().use { server ->
            val api = createPaideuoApi(server.url("/").toString())
            val log = TrainingLog(api, { SavedSession("token", "owner") }, journal) {}
            val date = LocalDate.parse("2026-12-08")
            val fields = JsonObject(mapOf("energy" to JsonPrimitive(4)))
            server.enqueue(MockResponse().setResponseCode(503).setBody("{}"))
            val failed = runCatching { log.saveCheckIn("owner", date, fields) }
            assertTrue(failed.exceptionOrNull() is HttpException)
            val stored = log.pendingCheckIn("owner", date)
            assertEquals(fields.toString(), stored?.payload)
            assertEquals(WriteState.Pending.name, stored?.state)
            val initial = server.takeRequest().body.readUtf8()

            server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setBody(fields.toString()))
            assertEquals(fields, log.saveCheckIn("owner", date, fields))
            assertEquals(initial, server.takeRequest().body.readUtf8())
            assertNull(log.pendingCheckIn("owner", date))
        }
    }

    @Test fun partitionsSavedWritesByServerAndOwner() = runBlocking {
        val dao = FakeDao()
        val a = LogWriteJournal(dao, "https://a.example")
        val b = LogWriteJournal(dao, "https://b.example")
        a.stage("owner-a", "checkin", "2026-12-09", """{"energy":4}""")
        a.stage("owner-b", "performance", "op2", """{"weight":5}""")
        b.stage("owner-a", "performance", "op3", """{"weight":9}""")
        assertTrue(a.measurements("owner-a").isEmpty())
        assertEquals(1, a.measurements("owner-b").size)
        assertEquals(1, b.measurements("owner-a").size)
        assertNull(a.read("owner-b", "checkin", "2026-12-09"))
    }

    @Test fun distinguishesPermanentRejectionFromUnconfirmedSave() {
        fun http(code: Int) = HttpException(Response.error<String>(code, "failed".toResponseBody()))
        for (code in listOf(400, 404, 409, 422)) {
            assertEquals(WriteState.Rejected, classifyWriteFailure(http(code)))
        }
        for (code in listOf(401, 403, 408, 429, 500, 503)) {
            assertEquals(WriteState.Pending, classifyWriteFailure(http(code)))
        }
        assertEquals(WriteState.Pending, classifyWriteFailure(IOException("offline")))
        assertNotEquals(writeStateMessage(WriteState.Confirmed), writeStateMessage(WriteState.Pending))
    }
}
