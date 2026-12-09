package cloud.cyborgdev.paideuo

import java.time.Instant
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Test

class HealthConnectPreviewTest {
    private val start = Instant.parse("2026-12-05T15:54:00Z").toEpochMilli()
    private val end = Instant.parse("2026-12-05T17:00:00Z").toEpochMilli()

    @Test fun samplePayloadRetainsSourcesAndExactTimes() {
        val result = LocalHeartRatePreview(
            start, end,
            listOf(
                LocalHeartRateSource("com.wahoofitness.fitness", listOf(start + 19_000L to 120L, start + 20_000L to 122L)),
                LocalHeartRateSource("other.app", listOf(start + 21_000L to 126L)),
            ),
            emptyList(),
        )
        assertEquals(3, result.sampleCount)
        assertEquals(start + 19_000L, result.firstSampleAt)
        assertEquals(start + 21_000L, result.lastSampleAt)
        val payload = result.upload()
        assertEquals(start.toString(), payload.getValue("startedAt").jsonPrimitive.content)
        assertEquals(end.toString(), payload.getValue("stoppedAt").jsonPrimitive.content)
        val sources = payload.getValue("sources").jsonArray
        assertEquals(2, sources.size)
        assertEquals("com.wahoofitness.fitness", sources[0].jsonObject.getValue("packageName").jsonPrimitive.content)
        assertEquals(
            (start + 19_000L).toString(),
            sources[0].jsonObject.getValue("samples").jsonArray[0].jsonArray[0].jsonPrimitive.content,
        )
    }

    @Test fun heartRatePermissionAloneIsEnoughForLocalImport() {
        val hrOnly = setOf(healthConnectHeartRatePermission)
        assertTrue(canReadHeartRate(hrOnly))
        assertFalse(canReadExercise(hrOnly))
        assertTrue(canReadExercise(healthConnectReadPermissions))
        assertFalse(canReadHeartRate(setOf(healthConnectExercisePermission)))
        assertFalse(canReadHeartRate(emptySet()))
    }

    @Test fun emptyPreviewDoesNotInventZeroValuedMeasurements() {
        val result = LocalHeartRatePreview(start, end, emptyList(), emptyList())
        assertEquals(0, result.sampleCount)
        assertNull(result.firstSampleAt)
        assertNull(result.lastSampleAt)
        assertEquals(0, result.upload().getValue("sources").jsonArray.size)
    }
}
