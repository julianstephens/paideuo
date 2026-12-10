package cloud.cyborgdev.paideuo

import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HeartRateSyncStatusTest {
    private fun read(body: String) =
        HeartRateSyncStatus.from(apiJson.parseToJsonElement(body).jsonObject)

    @Test fun emptyResponseMeansWaitingNotAbsence() {
        val value = read("""{"available":true,"connected":true,"eligible":true,"nextSyncAt":1797000000000,
            "summary":{"outcome":"empty","attemptedAt":1796900000000},"recording":null}""")
        assertEquals(HeartRateSyncKind.WAITING, value.kind)
        assertTrue(value.canRetryCloud)
        assertEquals(1797000000000L, value.nextSyncAt)
        assertEquals(1796900000000L, value.attemptedAt)
    }

    @Test fun permissionAndProviderFailuresHaveDistinctActions() {
        val base = """"available":true,"connected":true,"eligible":true,"recording":null,"""
        val denied = read("{$base\"summary\":{\"outcome\":\"permission_denied\"}}")
        assertEquals(HeartRateSyncKind.PERMISSION_DENIED, denied.kind)
        assertFalse(denied.canRetryCloud)
        assertEquals(HeartRateSyncKind.NOT_CONNECTED,
            read("""{"available":true,"connected":false,"eligible":true,"summary":null,"recording":null}""").kind)
        assertEquals(HeartRateSyncKind.PROVIDER_UNAVAILABLE,
            read("""{"available":false,"connected":false,"eligible":true,"summary":null,"recording":null}""").kind)
        assertEquals(HeartRateSyncKind.NOT_ELIGIBLE,
            read("""{"available":true,"connected":true,"eligible":false,"summary":null,"recording":null}""").kind)
        assertEquals(HeartRateSyncKind.INCOMPLETE,
            read("{$base\"summary\":{\"outcome\":\"incomplete\"}}").kind)
        assertEquals(HeartRateSyncKind.REQUEST_FAILED,
            read("{$base\"summary\":{\"outcome\":\"request_failed\"}}").kind)
        assertEquals(HeartRateSyncKind.TOO_LARGE,
            read("{$base\"summary\":{\"outcome\":\"recording_too_large\"}}").kind)
    }

    @Test fun recordingPreservesSourceAndFreshnessEvenAfterEmptyCloudCheck() {
        val fresh = read("""{"available":true,"connected":true,"eligible":true,
            "summary":{"outcome":"empty"},"recording":{"provider":"health-connect","stale":false,
            "sampleCount":3043,"sources":["com.wahoofitness.fitness"]}}""")
        assertEquals(HeartRateSyncKind.READY, fresh.kind)
        assertFalse(fresh.canRetryCloud)
        assertEquals("health-connect", fresh.provider)
        assertEquals(3043L, fresh.sampleCount)
        assertEquals(listOf("com.wahoofitness.fitness"), fresh.sources)
        val stale = read("""{"available":true,"connected":true,"eligible":true,"summary":null,
            "recording":{"provider":"google-health","stale":true,"sampleCount":90,"sources":[]}}""")
        assertEquals(HeartRateSyncKind.STALE, stale.kind)
        assertTrue(stale.canRetryCloud)
    }

    @Test fun noPreviousAttemptIsNotDeclaredMissingOrFailed() {
        val unknown = read("""{"available":true,"connected":true,"eligible":true,"summary":null,
            "recording":null,"nextSyncAt":null}""")
        assertEquals(HeartRateSyncKind.UNKNOWN, unknown.kind)
        assertTrue(unknown.canRetryCloud)
    }
}
