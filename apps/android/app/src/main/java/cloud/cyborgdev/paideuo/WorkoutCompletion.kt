package cloud.cyborgdev.paideuo

import java.time.Instant
import java.time.ZoneId
import kotlin.math.roundToLong
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put

internal fun WorkoutExecution.completionDate(): String {
    val zone = progress.timezone?.let(ZoneId::of) ?: ZoneId.systemDefault()
    return Instant.ofEpochMilli(checkNotNull(finishedAtMs)).atZone(zone).toLocalDate().toString()
}

internal fun List<TimerSection>.recordedMinutes(execution: WorkoutExecution, now: ExecutionTime): Long? =
    takeIf { it.isNotEmpty() }?.sumOf { it.elapsedAt(execution, now) }?.let { (it / 60_000.0).roundToLong() }

private fun <T : Any> List<StrengthSet>.uniform(value: (StrengthSet) -> T?): T? =
    firstOrNull()?.let(value)?.takeIf { first -> all { value(it) == first } }

// Active time uses a monotonic clock, whereas the API's interval boundaries use wall time.
// Normalize only the outbound representation: keep the original local timer data intact
// for review, and ensure retries satisfy both server duration invariants.
internal fun normalizedSectionActiveDurations(
    sections: List<TimerSection>,
    workoutActiveMs: Long,
): List<Long?> {
    var remaining = workoutActiveMs.coerceAtLeast(0)
    return sections.map { section ->
        section.closedElapsedMs?.let { recorded ->
            val wallDuration = (checkNotNull(section.stoppedAtMs) - section.startedAtMs).coerceAtLeast(0)
            val normalized = recorded.coerceIn(0, minOf(wallDuration, remaining))
            remaining -= normalized
            normalized
        }
    }
}

internal fun WorkoutExecution.completionPayload(data: WorkoutReviewData): JsonObject {
    val components = prescription.components
    val progress = progress
    val sectionsByPosition = data.sections.groupBy { it.componentPosition(components) }
    val observations = data.measurements.filter { it.type == "aerobic_sample" }.map {
        it.payload as JsonObject
    }.groupBy { it.string("componentKey") }
    val results = components.mapIndexedNotNull { position, component ->
        val result = progress.component(position)
        val duration = result.durationMin ?: if (component.explicitTimer) {
            sectionsByPosition[position].orEmpty().recordedMinutes(this, data.now)
        } else null
        if (result.sets.isEmpty() && duration == null && result.rounds == null &&
            result.notes.isBlank() && result.rpe == null) return@mapIndexedNotNull null
        buildJsonObject {
            put("componentKey", checkNotNull(component.key) { "A recorded component has no server key." })
            if (result.sets.isNotEmpty()) put("sets", result.sets.size)
            if (component.isStrength) put("strengthSets", JsonArray(
                result.records.zip(result.sets).map { (record, set) ->
                    buildJsonObject {
                        put("setNumber", record.ordinal.toLong() + 1)
                        val load = set.load
                        put("load", if (load == null) JsonNull else buildJsonObject {
                            put("value", load)
                            put("unit", set.unit)
                        })
                        put("reps", set.reps)
                        put("rpe", set.rpe)
                        if (set.notes.isNotBlank()) put("notes", set.notes)
                        put("recordedAt", record.capturedAtMs)
                    }
                },
            ))
            result.sets.uniform { set -> set.load?.let { it to set.unit } }?.let { (load, unit) ->
                put("load", buildJsonObject {
                    put("value", load)
                    put("unit", unit)
                })
            }
            result.sets.uniform { it.reps }?.let { put("reps", it) }
            (result.rpe ?: result.sets.uniform { it.rpe })?.let { put("rpe", it) }
            duration?.let { put("durationMin", it) }
            result.rounds?.let { put("rounds", it) }
            if (result.notes.isNotBlank()) put("notes", result.notes)
        }
    }
    check(observations.keys.all { key -> key != null && components.any {
        it.key == key && it.classification?.value == "aerobic" && it.samplingProtocol != null
    } }) { "An aerobic observation has no matching server protocol." }
    val logs = components.mapIndexedNotNull { position, component ->
        val benchmark = progress.component(position).benchmark
        val samples = observations[component.key] ?: if (benchmark != null) emptyList() else return@mapIndexedNotNull null
        val protocol = checkNotNull(component.samplingProtocol)
        check(benchmark == null || protocol.kind.value == "cycling_benchmark" && benchmark.isValid()) {
            "Review the cycling benchmark setup and result."
        }
        val normalized = samples.map { sample ->
            JsonObject(sample.toMutableMap().apply {
                remove("componentKey")
                remove("sectionId")
                sample.string("sectionStartedAt")?.let { timestamp ->
                    val millis = timestamp.toLongOrNull() ?: Instant.parse(timestamp).toEpochMilli()
                    put("sectionStartedAt", JsonPrimitive(millis))
                }
            })
        }
        check(normalized.size <= 360) { "Use up to 360 observations per aerobic component." }
        if (protocol.kind.value == "cycling_4x4") {
            val minutes = normalized.mapNotNull { sample ->
                sample.string("minute")?.let { sample.string("bout") to it }
            }
            val bikeObservations = normalized.filter { it.string("rpm") != null || it.string("resistance") != null }
            check(minutes.size == minutes.distinct().size) {
                "Review ${component.name} and keep one power observation per interval minute."
            }
            check(bikeObservations.distinctBy { it.string("bout") }.size == bikeObservations.size) {
                "Review ${component.name} and keep one cadence or resistance observation per interval."
            }
        }
        buildJsonObject {
            put("componentKey", component.key)
            put("protocol", buildJsonObject {
                put("kind", protocol.kind.value)
                protocol.intervalMinutes?.let { put("intervalMinutes", it) }
            })
            put("samples", JsonArray(normalized))
            if (benchmark != null) {
                put("benchmark", buildJsonObject {
                    put("bike", benchmark.bike)
                    put("resistance", benchmark.resistance)
                    put("targetRpm", benchmark.targetRpm)
                })
                benchmark.consoleWatts?.let { put("consoleWatts", it) }
                benchmark.consoleRpm?.let { put("consoleRpm", it) }
                benchmark.durationSeconds?.let { put("benchmarkSeconds", it) }
                benchmark.effort?.let { put("benchmarkRpe", it) }
            }
        }
    }
    val started = checkNotNull(startedAtMs)
    val stopped = checkNotNull(finishedAtMs)
    val sections = data.sections.sortedBy { it.startedAtMs }
    check(started > 0 && stopped >= started && sections.size <= 1000) { "Check the workout timing before syncing." }
    val activeDuration = elapsedMs.coerceIn(0, stopped - started)
    val sectionActiveDurations = normalizedSectionActiveDurations(sections, activeDuration)
    var previousEnd = started
    val timed = sections.mapIndexed { index, section ->
        val end = checkNotNull(section.stoppedAtMs)
        check(section.startedAtMs >= previousEnd && end >= section.startedAtMs && end <= stopped) {
            "The recorded sections fall outside the workout timer."
        }
        previousEnd = end
        buildJsonObject {
            put("startedAt", section.startedAtMs)
            put("stoppedAt", end)
            sectionActiveDurations[index]?.let { put("activeDurationMs", it) }
            put("target", buildJsonObject {
                when (val target = section.target) {
                    is SectionTarget.Component -> {
                        check(components.any { it.key == target.key }) { "A timed component has no server key." }
                        put("kind", "component")
                        put("key", target.key)
                    }
                    is SectionTarget.Routine -> {
                        put("kind", "routine")
                        put("id", target.id)
                        put("round", target.round)
                    }
                }
            })
        }
    }
    val outcomes = components.mapIndexedNotNull { position, component ->
        progress.component(position).outcome?.let { outcome ->
            check(outcome.valid())
            buildJsonObject {
                put("componentKey", checkNotNull(component.key))
                outcome.wire().forEach { (key, value) -> put(key, value) }
            }
        }
    }
    if (outcomes.isNotEmpty()) {
        check(progress.remoteCompleted || outcomes.size == components.size) { "Declare every component outcome before completing a workout." }
        check(outcomes.map { it.string("componentKey") }.distinct().size == outcomes.size)
    }
    return buildJsonObject {
        put("revision", revision)
        put("action", if (progress.remoteCompleted) "edit-completion" else "complete")
        put("componentResults", JsonArray(results))
        if (outcomes.isNotEmpty()) put("componentExecutions", JsonArray(outcomes))
        put("completion", buildJsonObject {
            put("completedDate", progress.completedDate ?: completionDate())
            put("notes", progress.notes)
            progress.unavailableMeasurements?.let { values -> put("unavailableMeasurements", JsonArray(values.map { it.wire() })) }
            progress.sessionRpe?.let { put("sessionRpe", it) }
            put("aerobicMeasurements", JsonArray(logs))
            put("timing", buildJsonObject {
                put("startedAt", started)
                put("stoppedAt", stopped)
                put("activeDurationMs", activeDuration)
                put("sections", JsonArray(timed))
            })
        })
    }
}

internal fun JsonObject.string(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull
