package cloud.cyborgdev.paideuo

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HeartRateAnalysisModelsTest {
    @Test fun recordingKeepsIndependentSourcesAndFiltersOutOfWindowSamples() {
        val recording = HeartRecording.from(apiJson.parseToJsonElement("""
            {"provider":"health-connect","startedAt":1000,"stoppedAt":11000,"stale":false,
            "series":[
              {"source":{"id":"wahoo","platform":"Android","app":"Wahoo","device":"Armband"},
               "samples":[[1000,120],[4000,140],[11000,180],[4000,140]]},
              {"source":{"id":"watch","platform":"Android","app":"Watch","device":"Wrist"},
               "samples":[[3000,90],[7000,100]]}]}
        """).jsonObject)
        assertEquals(2, recording.sources.size)
        assertEquals(2, recording.sources[0].samples.size)
        assertEquals(2, recording.sources[1].samples.size)
        assertEquals("Wahoo · Armband", recording.sources[0].label)
        assertEquals(130 to 140, heartStats(recording.sources[0].samples, 1000, 11000))
        assertEquals(95 to 100, heartStats(recording.sources[1].samples, 1000, 11000))
        assertNull(heartStats(recording.sources[0].samples, 8000, 11000))
        assertEquals(null, recording.exerciseId)
    }

    @Test fun rangeValidationAndParsingMatchBackendNonOverlapRules() {
        assertEquals(62_125L, parseHeartOffset("1:02.125"))
        assertEquals("1:02.125", formatHeartOffset(62_125L))
        assertEquals(null, parseHeartOffset("1:99"))
        assertEquals(null, parseHeartOffset("-1:00"))
        val entries = listOf(HeartRange("squat", 0, 5000), HeartRange("cycle", 5000, 10000))
        assertTrue(validateHeartRanges(entries, 10000, setOf("squat", "cycle")))
        assertFalse(validateHeartRanges(entries.reversed(), 10000, setOf("squat", "cycle")))
        assertFalse(validateHeartRanges(entries + HeartRange("cycle", 9000, 10000), 10000, setOf("squat", "cycle")))
        assertFalse(validateHeartRanges(entries, 9000, setOf("squat", "cycle")))
        assertFalse(validateHeartRanges(entries, 10000, setOf("squat")))
    }

    @Test fun revisionedSaveRetainsBasisAndDoesNotMutateWorkoutTimer() {
        val state = HeartRangeState.from(apiJson.parseToJsonElement("""
            {"basis":{"startedAt":1000,"stoppedAt":11000,"exerciseId":null},"current":true,
            "components":[{"key":"squat","name":"Front squat"}],
            "saved":{"revision":"revision-1","stale":false,
              "basis":{"startedAt":1000,"stoppedAt":11000,"exerciseId":null},
              "ranges":[{"componentKey":"squat","startOffsetMs":0,"endOffsetMs":5000}]}}
        """).jsonObject)
        val record = HeartRecording("health-connect", 1000, 11000, false, null, emptyList())
        assertTrue(state.editable(record))
        assertFalse(state.editable(record.copy(stale = true)))
        assertFalse(state.editable(record.copy(stop = 12000)))
        val request = state.request("save", state.ranges)
        assertEquals("revision-1", request.getValue("revision").jsonPrimitive.content)
        assertEquals(1000L, request.getValue("basis").jsonObject.hrLong("startedAt"))
        assertEquals(5000L, request.getValue("ranges").jsonArray.single().jsonObject.hrLong("endOffsetMs"))
        assertEquals("reset", state.request("reset").getValue("action").jsonPrimitive.content)
        assertNotNull(parseHeartDraft(listOf(HeartRangeDraft("squat", "0:00", "0:05")), state))
        assertNull(parseHeartDraft(listOf(HeartRangeDraft("squat", "0:05", "0:00")), state))
    }

    @Test fun denseRecordingProducesConnectedAverageTrendRatherThanScatter() {
        val samples = (0 until 4_800).map { second ->
            HeartSample(second * 1_000L, if (second % 2 == 0) 100.0 else 120.0)
        }
        val segments = heartTrendSegments(samples, 0L, 4_800_000L)
        assertEquals(1, segments.size)
        assertTrue(segments.single().size in 100..130)
        assertTrue(segments.single().all { it.bpm in 109.0..111.0 })
        assertEquals(110 to 120, heartStats(samples, 0L, 4_800_000L))
    }

    @Test fun trendSplitsOnlyAtGapsInOriginalSamplesAndKeepsRawDataUntouched() {
        val samples = (0 until 60).map { HeartSample(it * 1_000L, 90.0) } +
            (90 until 150).map { HeartSample(it * 1_000L, 145.0) }
        val segments = heartTrendSegments(samples, 0L, 150_000L, buckets = 8)
        assertEquals(2, segments.size)
        assertTrue(segments.first().all { it.bpm == 90.0 })
        assertTrue(segments.last().all { it.bpm == 145.0 })
        assertEquals(120, samples.size)
        assertEquals(145.0, samples.last().bpm, 0.0)
        assertEquals(emptyList<List<HeartSample>>(), heartTrendSegments(emptyList(), 0L, 10_000L))
    }

    @Test fun isolatedHeartRateMeasurementsRemainVisible() {
        val points = listOf(HeartSample(1_000L, 95.0), HeartSample(40_000L, 132.0))
        val segments = heartTrendSegments(points, 0L, 50_000L)
        assertEquals(2, segments.size)
        assertEquals(listOf(95.0, 132.0), segments.map { it.single().bpm })
    }

    @Test fun downsamplingKeepsPeakAndSeparateGaps() {
        val samples = (0 until 1000).map {
            HeartSample(it * 1000L, if (it == 501) 195.0 else 125.0)
        }
        val selected = downsampleHeart(samples, 0, 1_000_000, 80)
        assertTrue(selected.size <= 160)
        assertTrue(selected.any { it.bpm == 195.0 && it.time == 501_000L })
    }
}
