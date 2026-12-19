package cloud.cyborgdev.paideuo

import java.io.IOException
import kotlinx.serialization.SerializationException
import okhttp3.ResponseBody.Companion.toResponseBody
import retrofit2.HttpException
import retrofit2.Response
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class V2RehearsalDiagnosticsTest {
    private fun http(status: Int, body: String) =
        HttpException(Response.error<Unit>(status, body.toResponseBody()))

    @Test fun declarationFailureShowsHttpStatusAndKnownServerMessage() {
        val message = v2RehearsalFailure(V2RehearsalAction.DECLARE,
            http(400, """{"message":"Invalid V2 device declaration.","data":{"token":"private"}}"""))
        assertEquals("Declare this installation failed. HTTP 400: Invalid V2 device declaration. Inspect the local journal before retrying.", message)
    }

    @Test fun unknownOrMalformedServerBodyCannotLeakIntoDiagnostics() {
        val body = """{"message":"secret token and installation ID","data":{"credential":"private"}}"""
        val known = v2RehearsalFailure(V2RehearsalAction.INSPECT_SERVER, http(409, body))
        assertEquals("Inspect server reconciliation failed. HTTP 409: Reconciliation conflict. Inspect the local journal before retrying.", known)
        val malformed = v2RehearsalFailure(V2RehearsalAction.DECLARE, http(500, "private"))
        assertTrue(malformed.contains("HTTP 500"))
        assertFalse(malformed.contains("private"))
        assertFalse(known.contains("secret"))
    }

    @Test fun localAndNetworkFailuresUseFixedSafeReasons() {
        val action = V2RehearsalAction.SUBMIT_OR_REPLAY
        listOf(
            IOException("private URL") to "Network or local I/O failed.",
            SerializationException("private JSON") to "Response or journal payload could not be decoded.",
            IllegalStateException("private journal ID") to "Protocol or local journal validation failed.",
            Exception("private") to "Unexpected rehearsal failure.",
        ).forEach { (error, reason) ->
            val message = v2RehearsalFailure(action, error)
            assertTrue(message.contains(reason))
            assertFalse(message.contains("private"))
        }
    }
}
