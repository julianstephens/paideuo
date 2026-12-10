package cloud.cyborgdev.paideuo

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.put

internal fun JsonObject.hrText(key: String): String? = (get(key) as? JsonPrimitive)?.content
internal fun JsonObject.hrLong(key: String): Long? = (get(key) as? JsonPrimitive)?.longOrNull
internal fun JsonObject.hrBool(key: String): Boolean = (get(key) as? JsonPrimitive)?.booleanOrNull == true

internal data class HeartSample(val time: Long, val bpm: Double)
internal data class HeartSource(val label: String, val samples: List<HeartSample>) {
    val average: Double? get() = samples.takeIf { it.isNotEmpty() }?.map { it.bpm }?.average()
    val peak: Double? get() = samples.maxOfOrNull { it.bpm }
}
internal data class HeartRecording(
    val provider: String, val start: Long, val stop: Long, val stale: Boolean,
    val exerciseId: String?, val sources: List<HeartSource>,
) {
    val duration get() = stop - start
    fun selected(index: Int) = sources.getOrNull(index)
    companion object {
        fun from(json: JsonObject): HeartRecording {
            val start = requireNotNull(json.hrLong("startedAt"))
            val stop = requireNotNull(json.hrLong("stoppedAt"))
            require(stop > start) { "Invalid heart-rate recording window." }
            val series = (json["series"] as? JsonArray).orEmpty().mapNotNull { item ->
                val source = item as? JsonObject ?: return@mapNotNull null
                val origin = (source["source"] as? JsonObject)
                val title = listOfNotNull(origin?.hrText("app"), origin?.hrText("device"))
                    .filter(String::isNotBlank).joinToString(" · ").ifBlank {
                        origin?.hrText("id") ?: "Unknown source"
                    }
                val points = (source["samples"] as? JsonArray).orEmpty().mapNotNull { pair ->
                    val values = pair as? JsonArray ?: return@mapNotNull null
                    if (values.size != 2) return@mapNotNull null
                    val timestamp = (values[0] as? JsonPrimitive)?.longOrNull ?: return@mapNotNull null
                    val bpm = (values[1] as? JsonPrimitive)?.doubleOrNull ?: return@mapNotNull null
                    if (timestamp !in start until stop || !bpm.isFinite() || bpm <= 0.0) return@mapNotNull null
                    HeartSample(timestamp, bpm)
                }.distinctBy { it.time to it.bpm }.sortedBy { it.time }
                HeartSource(title, points)
            }
            return HeartRecording(json.hrText("provider") ?: "unknown", start, stop,
                json.hrBool("stale"), json.hrText("exerciseId")?.takeUnless { it == "null" }, series)
        }
    }
}
internal data class HeartComponent(val key: String, val name: String)
internal data class HeartRange(val componentKey: String, val startOffsetMs: Long, val endOffsetMs: Long)
internal data class HeartBasis(val startedAt: Long, val stoppedAt: Long, val exerciseId: String?) {
    fun json() = buildJsonObject {
        put("startedAt", startedAt); put("stoppedAt", stoppedAt)
        put("exerciseId", exerciseId)
    }
}
internal data class HeartRangeState(
    val basis: HeartBasis, val current: Boolean, val components: List<HeartComponent>,
    val revision: String?, val ranges: List<HeartRange>, val stale: Boolean,
) {
    fun matches(recording: HeartRecording) = basis.startedAt == recording.start &&
        basis.stoppedAt == recording.stop && basis.exerciseId == recording.exerciseId
    fun editable(recording: HeartRecording) = current && !stale && !recording.stale && matches(recording)
    companion object {
        fun from(json: JsonObject): HeartRangeState {
            fun parseBasis(obj: JsonObject) = HeartBasis(
                requireNotNull(obj.hrLong("startedAt")),
                requireNotNull(obj.hrLong("stoppedAt")), obj.hrText("exerciseId")?.takeUnless { it == "null" },
            )
            val basis = parseBasis(requireNotNull(json["basis"] as? JsonObject))
            val saved = json["saved"] as? JsonObject
            val components = (json["components"] as? JsonArray).orEmpty().mapNotNull {
                val item = it as? JsonObject ?: return@mapNotNull null
                val key = item.hrText("key") ?: return@mapNotNull null
                HeartComponent(key, item.hrText("name") ?: key)
            }
            val ranges = (saved?.get("ranges") as? JsonArray).orEmpty().mapNotNull {
                val item = it as? JsonObject ?: return@mapNotNull null
                HeartRange(item.hrText("componentKey") ?: return@mapNotNull null,
                    item.hrLong("startOffsetMs") ?: return@mapNotNull null,
                    item.hrLong("endOffsetMs") ?: return@mapNotNull null)
            }
            return HeartRangeState(basis, json.hrBool("current"), components,
                saved?.hrText("revision"), ranges, saved?.hrBool("stale") == true)
        }
    }
    fun request(action: String, entries: List<HeartRange> = emptyList()) = buildJsonObject {
        put("action", action)
        put("basis", basis.json())
        put("revision", revision)
        if (action == "save") put("ranges", buildJsonArray {
            entries.forEach { range ->
                add(buildJsonObject {
                    put("componentKey", range.componentKey)
                    put("startOffsetMs", range.startOffsetMs)
                    put("endOffsetMs", range.endOffsetMs)
                })
            }
        })
    }
}
internal fun validateHeartRanges(entries: List<HeartRange>, duration: Long, keys: Set<String>): Boolean {
    if (entries.size > 1000 || duration <= 0) return false
    var previousEnd = 0L
    entries.forEach { item ->
        if (item.componentKey !in keys || item.startOffsetMs < previousEnd ||
            item.endOffsetMs <= item.startOffsetMs || item.endOffsetMs > duration) return false
        previousEnd = item.endOffsetMs
    }
    return true
}
internal fun parseHeartOffset(input: String): Long? {
    val parts = Regex("^(\\d+):([0-5]\\d)(?:\\.(\\d{1,3}))?$").matchEntire(input.trim()) ?: return null
    val minutes = parts.groupValues[1].toLongOrNull() ?: return null
    val seconds = parts.groupValues[2].toLong()
    val millis = parts.groupValues[3].padEnd(3, '0').toLongOrNull() ?: 0L
    return runCatching { Math.addExact(Math.multiplyExact(minutes, 60_000), seconds * 1_000 + millis) }.getOrNull()
}
internal fun formatHeartOffset(ms: Long): String {
    val minutes = ms / 60_000
    val seconds = (ms / 1_000) % 60
    val millis = ms % 1_000
    return "$minutes:${seconds.toString().padStart(2, '0')}" +
        if (millis > 0) ".${millis.toString().padStart(3, '0')}" else ""
}
internal fun heartStats(points: List<HeartSample>, start: Long, stop: Long): Pair<Int, Int>? {
    val window = points.filter { it.time >= start && it.time < stop }
    if (window.isEmpty()) return null
    return window.map { it.bpm }.average().toInt() to window.maxOf { it.bpm }.toInt()
}
internal fun downsampleHeart(points: List<HeartSample>, start: Long, stop: Long, buckets: Int = 90): List<HeartSample> {
    if (points.size <= buckets * 2 || stop <= start) return points
    val step = (stop - start).toDouble() / buckets
    return points.groupBy { ((it.time - start) / step).toInt().coerceIn(0, buckets - 1) }
        .toSortedMap().values.flatMap { bucket ->
            val low = bucket.minBy { it.bpm }; val high = bucket.maxBy { it.bpm }
            listOf(low, high).distinct().sortedBy { it.time }
        }.sortedBy { it.time }
}

/**
 * One averaged point per timeline bucket, separated at genuine gaps in the RAW samples.
 * Bucketing is for presentation only: selected samples and the displayed average/peak
 * statistics continue to come from the original measurements.
 *
 * A fixed 15-second gap threshold prevents the chart from inventing a signal during
 * missing measurements. Crucially, gaps are checked BEFORE reducing sample density.
 */
internal fun heartTrendSegments(
    points: List<HeartSample>,
    start: Long,
    stop: Long,
    buckets: Int = 120,
    maxRawGapMs: Long = 15_000L,
): List<List<HeartSample>> {
    if (stop <= start || buckets <= 0 || points.isEmpty()) return emptyList()
    val sorted = points.asSequence().filter { it.time >= start && it.time < stop }
        .sortedBy { it.time }.toList()
    if (sorted.isEmpty()) return emptyList()
    val bucketWidth = ((stop - start) / buckets).coerceAtLeast(1L)
    val segments = mutableListOf<MutableList<HeartSample>>()
    for (sample in sorted) {
        if (segments.isEmpty() || sample.time - segments.last().last().time > maxRawGapMs) {
            segments.add(mutableListOf())
        }
        segments.last().add(sample)
    }
    return segments.map { segment ->
        segment.groupBy { (it.time - start) / bucketWidth }
            .toSortedMap().values.map { bucket ->
                HeartSample(
                    time = bucket[bucket.size / 2].time,
                    bpm = bucket.map { it.bpm }.average(),
                )
            }
    }
}
