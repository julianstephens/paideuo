package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import java.time.Instant
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal val healthConnectHeartRatePermission = HealthPermission.getReadPermission(HeartRateRecord::class)
internal val healthConnectExercisePermission = HealthPermission.getReadPermission(ExerciseSessionRecord::class)
internal val healthConnectReadPermissions = setOf(healthConnectHeartRatePermission, healthConnectExercisePermission)

internal fun canReadHeartRate(granted: Set<String>): Boolean = healthConnectHeartRatePermission in granted
internal fun canReadExercise(granted: Set<String>): Boolean = healthConnectExercisePermission in granted

internal data class LocalHeartRateSource(
    val packageName: String,
    val samples: List<Pair<Long, Long>>,
) {
    val sampleCount get() = samples.size
}

internal data class LocalExerciseMatch(
    val packageName: String,
    val start: Instant,
    val end: Instant,
    val overlapMs: Long,
)

internal data class LocalHeartRatePreview(
    val startedAt: Long,
    val stoppedAt: Long,
    val sources: List<LocalHeartRateSource>,
    val exerciseMatches: List<LocalExerciseMatch>,
) {
    val sampleCount get() = sources.sumOf { it.sampleCount }
    val firstSampleAt get() = sources.flatMap { it.samples }.minOfOrNull { it.first }
    val lastSampleAt get() = sources.flatMap { it.samples }.maxOfOrNull { it.first }

    fun upload(): JsonObject = JsonObject(mapOf(
        "startedAt" to JsonPrimitive(startedAt),
        "stoppedAt" to JsonPrimitive(stoppedAt),
        "sources" to JsonArray(sources.map { source ->
            JsonObject(mapOf(
                "packageName" to JsonPrimitive(source.packageName),
                "samples" to JsonArray(source.samples.map { (time, bpm) ->
                    JsonArray(listOf(JsonPrimitive(time), JsonPrimitive(bpm)))
                }),
            ))
        }),
    ))
}

/**
 * User-initiated foreground reads only. Does not persist or send samples;
 * upload occurs only after explicit confirmation in HealthConnectImportScreen.
 */
internal class HealthConnectRepository(private val context: Context) {
    fun available(): Boolean = HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE
    fun client(): HealthConnectClient = HealthConnectClient.getOrCreate(context)

    suspend fun permissions(client: HealthConnectClient): Set<String> =
        client.permissionController.getGrantedPermissions()

    suspend fun preview(client: HealthConnectClient, startMs: Long, stopMs: Long, includeExercise: Boolean): LocalHeartRatePreview {
        require(startMs > 0 && stopMs > startMs && stopMs - startMs <= 6 * 60 * 60 * 1000L)
        val start = Instant.ofEpochMilli(startMs)
        val stop = Instant.ofEpochMilli(stopMs)
        val window = TimeRangeFilter.between(start, stop)
        val groups = sortedMapOf<String, MutableSet<Pair<Long, Long>>>()
        var pageToken: String? = null
        var pages = 0
        do {
            val page = client.readRecords(ReadRecordsRequest(
                recordType = HeartRateRecord::class,
                timeRangeFilter = window,
                pageToken = pageToken,
                pageSize = 1000,
            ))
            for (record in page.records) {
                val packageName = record.metadata.dataOrigin.packageName
                val target = groups.getOrPut(packageName) { linkedSetOf() }
                for (sample in record.samples) {
                    val time = sample.time.toEpochMilli()
                    val bpm = sample.beatsPerMinute
                    if (time in startMs until stopMs && bpm in 1L..300L) {
                        target.add(time to bpm)
                    }
                }
            }
            pageToken = page.pageToken
            check(++pages < 1000) { "Too many Health Connect pages" }
        } while (!pageToken.isNullOrEmpty())

        val matches = mutableListOf<LocalExerciseMatch>()
        if (includeExercise) {
            var exerciseToken: String? = null
            var exercisePages = 0
            try {
                do {
                    val page = client.readRecords(ReadRecordsRequest(
                        recordType = ExerciseSessionRecord::class,
                        timeRangeFilter = window,
                        pageToken = exerciseToken,
                        pageSize = 1000,
                    ))
                    for (record in page.records) {
                        val overlap = minOf(stopMs, record.endTime.toEpochMilli()) -
                            maxOf(startMs, record.startTime.toEpochMilli())
                        if (overlap > 0) {
                            matches.add(LocalExerciseMatch(
                                record.metadata.dataOrigin.packageName,
                                record.startTime,
                                record.endTime,
                                overlap,
                            ))
                        }
                    }
                    exerciseToken = page.pageToken
                    check(++exercisePages < 1000) { "Too many exercise-session pages" }
                } while (!exerciseToken.isNullOrEmpty())
            } catch (_: SecurityException) {
                // Exercise access was revoked during the optional query.
                // Preserve the already-read heart-rate series.
                matches.clear()
            }
        }

        val sources = groups.entries.filter { it.value.isNotEmpty() }.map { (name, values) ->
            LocalHeartRateSource(name, values.sortedWith(compareBy({ it.first }, { it.second })))
        }
        return LocalHeartRatePreview(
            startMs, stopMs, sources,
            matches.sortedByDescending { it.overlapMs },
        )
    }
}
