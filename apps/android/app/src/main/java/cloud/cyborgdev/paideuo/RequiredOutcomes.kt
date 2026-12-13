package cloud.cyborgdev.paideuo

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Serializable
data class OutcomeReference(val scope: String, val field: String, val componentKey: String? = null, val cueKey: String? = null)

@Serializable
data class UnavailableOutcome(val reference: OutcomeReference, val reason: String) {
    internal fun wire() = buildJsonObject {
        put("measurement", buildJsonObject {
            put("scope", reference.scope)
            put("field", reference.field)
            reference.componentKey?.let { put("componentKey", it) }
            reference.cueKey?.let { put("cueKey", it) }
        })
        put("reason", reason)
    }
}

internal data class MissingOutcome(val reference: OutcomeReference, val label: String)

internal fun WorkoutExecution.missingRequiredOutcomes(
    actuals: Map<Int, ComponentProgress>, effort: Double?, data: WorkoutReviewData,
): List<MissingOutcome> = buildList {
    val snapshot = prescription
    if (snapshot.optional == true || snapshot.sessionType.value == "rest") return@buildList
    if (snapshot.requiredMeasurements.orEmpty().any { it.value == "rpe" } && effort == null)
        add(MissingOutcome(OutcomeReference("session", "rpe"), "Session RPE"))
    // Android always provides session timing in the completion payload.
    snapshot.components.forEachIndexed { position, component ->
        val key = component.key ?: return@forEachIndexed
        if (component.optional == true) return@forEachIndexed
        val result = actuals[position] ?: ComponentProgress()
        val sections = data.sections.filter { it.componentPosition(snapshot.components) == position }
        val duration = result.durationMin ?: if (component.explicitTimer) sections.recordedMinutes(this@missingRequiredOutcomes, data.now) else null
        val observations = data.measurements.filter { it.type == "aerobic_sample" }.mapNotNull { it.payload as? JsonObject }
            .filter { it.string("componentKey") == key }
        val sets = result.sets
        for (field in component.targets?.requiredMeasurements.orEmpty().map { it.value }) {
            val recorded = when(field) {
                "duration" -> duration != null
                "sets" -> sets.isNotEmpty()
                "reps" -> sets.isNotEmpty() && sets.all { !it.reps.isNullOrBlank() }
                "load" -> sets.isNotEmpty() && sets.all { it.load != null && !it.unit.isNullOrBlank() }
                "rpe" -> result.rpe != null || sets.isNotEmpty() && sets.all { it.rpe != null }
                "aerobicWatts" -> result.benchmark?.consoleWatts != null || observations.any { it.string("watts")?.toDoubleOrNull() != null }
                "aerobicTalk" -> observations.any { it.string("talk") in listOf("POS","EQ","NEG") }
                else -> true
            }
            if (!recorded) add(MissingOutcome(OutcomeReference("component", field, key), "${component.name} · ${measurementRequirementLabel(field)}"))
        }
        val protocol = component.samplingProtocol ?: return@forEachIndexed
        val required = protocol.requiredCueMeasurements.orEmpty().map { it.value }
        if (required.isEmpty()) return@forEachIndexed
        val seconds = sections.maxOfOrNull { it.elapsedAt(this@missingRequiredOutcomes, data.now) / 1000 } ?: result.durationMin?.times(60) ?: return@forEachIndexed
        val cues = WorkoutCues(component)
        for (cue in cues.requiredCues(seconds)) {
            val workTime = cues.workSeconds(cue.seconds)
            if (workTime <= 0) continue
            val cueKey = when {
                cue.minute != null -> "bout:${cue.bout}:minute:${cue.minute}"
                cue.phase != null -> "bout:${cue.bout}:${cue.phase}"
                else -> "elapsed:$workTime"
            }
            for (field in required) {
                if (!(if (field == "watts") cue.power else cue.talk)) continue
                val recorded = observations.any { sample ->
                    val matches = when {
                        cue.minute != null -> sample.string("bout")?.toIntOrNull() == cue.bout && sample.string("minute")?.toIntOrNull() == cue.minute
                        cue.phase != null -> sample.string("bout")?.toIntOrNull() == cue.bout && sample.string("phase") == cue.phase
                        else -> (sample.string("cueSeconds") ?: sample.string("elapsedSeconds"))?.toLongOrNull() == workTime
                    }
                    matches && (if (field == "watts") sample.string("watts")?.toDoubleOrNull() != null else sample.string("talk") in listOf("POS","EQ","NEG"))
                }
                val reference = OutcomeReference("cue", field, key, cueKey)
                if (!recorded && none { it.reference == reference }) add(MissingOutcome(reference, "${component.name} · $field · $cueKey"))
            }
        }
    }
}
