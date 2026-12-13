package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.ComponentTargetsSegmentsInner.Type
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import cloud.cyborgdev.paideuo.contracts.models.SamplingProtocol.Kind

internal data class WorkoutPhase(
    val type: Type, val start: Long, val end: Long, val bout: Int, val modality: String? = null,
)

internal data class MeasurementCue(
    val seconds: Long,
    val power: Boolean,
    val talk: Boolean,
    val bout: Int? = null,
    val phase: String? = null,
    val minute: Int? = null,
    val bikeFields: Boolean = power && bout == null,
)

// Match the web interval defaults and sampling cadence, using the section start as the timer origin.
internal class WorkoutCues(component: PrescriptionComponent) {
    val kind = component.samplingProtocol?.kind
    private val cyclingIntervals = kind == Kind.cycling_4x4
    private val walkingIntervals = kind == Kind.walking_intervals
    private val segments = component.targets?.segments.orEmpty()
    private val warmup = segments.takeWhile { it.type == Type.warmup }.sumOf { it.durationSeconds }
    val phases: List<WorkoutPhase> = buildList {
        val targets = component.targets
        if (segments.isNotEmpty() && (segments.any { it.type == Type.work } ||
            !cyclingIntervals && !walkingIntervals && kind != Kind.run_walk)) {
            var start = 0L
            var bout = 0
            for (segment in segments) {
                if (segment.durationSeconds <= 0) continue
                if (segment.type == Type.work) bout++
                if (cyclingIntervals && bout > 4) break
                val end = start + segment.durationSeconds
                add(WorkoutPhase(segment.type, start, end, bout, segment.modality?.value))
                start = end
            }
        } else if (cyclingIntervals || walkingIntervals || kind == Kind.run_walk || targets?.repetitions != null) {
            val work = targets?.workSeconds?.toLong()?.takeIf { it > 0 } ?: if (cyclingIntervals) 240 else 0
            val rest = targets?.restSeconds?.toLong()?.coerceAtLeast(0) ?: if (cyclingIntervals) 180 else 0
            val max = if (cyclingIntervals) 4L else 360L
            val count = (targets?.repetitions ?: if (cyclingIntervals) 4 else 0).coerceIn(0, max).toInt()
            if (work > 0) repeat(count) { index ->
                val start = index * (work + rest)
                add(WorkoutPhase(Type.work, start, start + work, index + 1))
                if (rest > 0 && index < count - 1) {
                    add(WorkoutPhase(Type.recovery, start + work, start + work + rest, index + 1))
                }
            }
        }
    }

    private val cues: List<MeasurementCue> = when (kind) {
        null, Kind.run_walk -> emptyList()
        Kind.cycling_4x4 -> phases.filter { it.type == Type.work }.flatMap { phase ->
            (1..minOf(4, ((phase.end - phase.start) / 60).toInt())).map { minute ->
                MeasurementCue(phase.start + minute * 60, power = true, talk = false, bout = phase.bout, minute = minute)
            }
        }
        Kind.walking_intervals -> phases.filter { it.bout > 0 && it.type in listOf(Type.work, Type.recovery) }
            .map { MeasurementCue(it.end, power = false, talk = true, bout = it.bout, phase = it.type.value) }
        else -> {
            val benchmark = kind == Kind.cycling_benchmark
            val walking = kind == Kind.walking
            val step = when (kind) {
                Kind.cycling_benchmark -> 60L
                Kind.cycling_endurance -> 600L
                Kind.walking -> 60L * (component.samplingProtocol?.intervalMinutes ?: 10)
                else -> 300L
            }
            val beforeCooldown = segments.indexOfFirst { it.type == Type.cooldown }
            val limit = if (beforeCooldown >= 0) segments.take(beforeCooldown).sumOf { it.durationSeconds } - warmup
                else if (benchmark) 900 else 21600
            (step..minOf(limit, if (benchmark) 900L else 21600L) step step).mapNotNull { seconds ->
                val power = !walking && (!benchmark || seconds % 180 == 0L)
                val talk = !benchmark || seconds % 300 == 0L
                if (power || talk) MeasurementCue(seconds + warmup, power, talk) else null
            }
        }
    }

    fun requiredCues(seconds: Long): List<MeasurementCue> = cues.filter { it.seconds <= seconds }

    fun measurementDeadlines(): List<Long> = cues.map { it.seconds }

    // Slot-based protocols retain their server-side uniqueness constraints.
    fun manualCue(seconds: Long, saved: Set<String>, sectionId: String, key: String): MeasurementCue? {
        if (seconds !in 0..21600) return null
        return when (kind) {
            Kind.cycling_continuous, Kind.cycling_endurance, Kind.cycling_benchmark ->
                MeasurementCue(seconds, power = true, talk = true)
            Kind.walking, Kind.run_walk -> MeasurementCue(seconds, power = false, talk = true)
            Kind.cycling_4x4, Kind.walking_intervals -> available(seconds)
                .lastOrNull { eventId(sectionId, key, it) !in saved }
            null -> null
        }
    }

    fun slotBased() = cyclingIntervals || walkingIntervals

    fun due(seconds: Long): MeasurementCue? =
        cues.lastOrNull { it.seconds <= seconds }?.takeIf {
            seconds - it.seconds < if (it.bout != null) 15 else 60
        }

    fun available(seconds: Long): List<MeasurementCue> =
        (cues + if (cyclingIntervals) phases.filter { it.type == Type.work }.map {
            MeasurementCue(it.start, power = false, talk = true, bout = it.bout, bikeFields = true)
        } else emptyList()).filter { it.seconds <= seconds }.sortedBy { it.seconds }

    fun eventId(sectionId: String, key: String, cue: MeasurementCue): String =
        if (cyclingIntervals) "4x4:$key:${cue.bout}:${cue.minute ?: "observation"}"
        else "$sectionId:${cue.seconds}"

    fun workSeconds(seconds: Long) = (seconds - warmup).coerceAtLeast(0)
}
