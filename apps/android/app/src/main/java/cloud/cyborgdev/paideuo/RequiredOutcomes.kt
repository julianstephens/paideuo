package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import kotlin.math.roundToLong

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
internal data class EvaluatedOutcome(val reference: OutcomeReference, val component: String, val state: String, val reason: String? = null)
internal data class OfflineCompleteness(val outcomes: List<EvaluatedOutcome>, val indeterminate: List<String>, val state: String) {
    val missing get() = outcomes.filter { it.state != "recorded" }.map {
        MissingOutcome(it.reference, "${it.component} · ${if (it.reference.scope == "session") sessionMeasurementLabel(it.reference.field) else measurementRequirementLabel(it.reference.field)}${it.reference.cueKey?.let { key -> " · $key" }.orEmpty()}")
    }
}
private fun JsonObject?.objects(key: String) = (this?.get(key) as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
private fun JsonObject?.number(key: String): Double? = (this?.get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it.isFinite() && it >= 0 }
private fun JsonObject?.effort(key: String) = number(key)?.let { it in 1.0..10.0 } == true
private fun JsonObject?.hasText(key: String) = (this?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.isNotBlank() == true
private fun JsonObject?.hasLoad() = (this?.get("load") as? JsonObject)?.let { it.number("value") != null && it.hasText("unit") } == true
private fun JsonObject?.talk() = this?.string("talk") in listOf("POS", "EQ", "NEG")

// Evaluate the same wire-shaped evidence as the persisted backend. This is also
// the entry point used by shared fixtures, not a test-only reimplementation.
internal fun evaluateOfflineCompleteness(session: JsonObject): OfflineCompleteness {
    val prescription = session["prescription"] as? JsonObject ?: return OfflineCompleteness(emptyList(), emptyList(), "not-applicable")
    if (session.string("status") != "completed" || prescription.string("optional") == "true" ||
        prescription.string("rest") == "true" || prescription.string("sessionType") == "rest" || prescription.string("kind") == "rest")
        return OfflineCompleteness(emptyList(), emptyList(), "not-applicable")
    val completion = session["completion"] as? JsonObject
    val dispositions = completion.objects("unavailableMeasurements").mapNotNull {
        val measurement = it["measurement"] as? JsonObject ?: return@mapNotNull null
        val ref = runCatching { apiJson.decodeFromString<OutcomeReference>(measurement.toString()) }.getOrNull() ?: return@mapNotNull null
        ref to (it.string("reason") ?: return@mapNotNull null)
    }.toMap()
    val outcomes = linkedMapOf<OutcomeReference, EvaluatedOutcome>()
    val unknown = mutableListOf<String>()
    fun add(ref: OutcomeReference, component: String, recorded: Boolean) {
        val reason = dispositions[ref]
        outcomes.putIfAbsent(ref, EvaluatedOutcome(ref, component, if (recorded) "recorded" else if (!reason.isNullOrBlank()) "unavailable" else "missing", if (!recorded) reason else null))
    }
    for (field in (prescription["requiredMeasurements"] as? JsonArray).orEmpty().map { it.jsonPrimitive.content }.distinct()) {
        if (field in listOf("duration", "rpe")) add(OutcomeReference("session", field), "Session",
            if (field == "duration") completion.number("actualDurationMin") != null else completion.effort("sessionRpe"))
    }
    val results = session.objects("componentResults").associateBy { it.string("componentKey") }
    for (raw in prescription.objects("components")) {
        val component = apiJson.decodeFromString<PrescriptionComponent>(raw.toString())
        val key = component.key ?: continue
        if (component.optional == true) continue
        val result = results[key]
        val sets = result.objects("strengthSets")
        val count = result.number("sets")
        val noSets = count == 0.0 && sets.isEmpty()
        fun allSets(predicate: (JsonObject) -> Boolean) = sets.isNotEmpty() && (count == null || count <= sets.size) && sets.all(predicate)
        val protocol = component.samplingProtocol
        val logs = completion.objects("aerobicMeasurements").filter { log ->
            val p = log["protocol"] as? JsonObject
            log.string("componentKey") == key && protocol != null && p?.string("kind") == protocol.kind.value &&
                p.number("intervalMinutes") == protocol.intervalMinutes?.toDouble()
        }
        val samples = logs.flatMap { it.objects("samples") }
        for (field in component.targets?.requiredMeasurements.orEmpty().map { it.value }.distinct()) {
            val recorded = when (field) {
                "duration" -> result.number("durationMin") != null
                "sets" -> count != null || sets.isNotEmpty()
                "reps" -> noSets || result.hasText("reps") || allSets { it.hasText("reps") }
                "load" -> noSets || result.hasLoad() || allSets { it.hasLoad() }
                "rpe" -> noSets || result.effort("rpe") || allSets { it.effort("rpe") }
                "aerobicWatts" -> logs.any { it.number("consoleWatts") != null } || samples.any { it.number("watts") != null }
                "aerobicTalk" -> samples.any { it.talk() }
                else -> continue
            }
            add(OutcomeReference("component", field, key), component.name, recorded)
        }
        val required = protocol?.requiredCueMeasurements.orEmpty().map { it.value }.distinct()
        if (required.isEmpty() || protocol?.kind?.value == "run_walk") continue
        val sections = (completion?.get("timing") as? JsonObject).objects("sections").filter {
            val target = it["target"] as? JsonObject
            target?.string("kind") == "component" && target.string("key") == key
        }
        val seconds = sections.maxOfOrNull { section ->
            (section.number("activeDurationMs") ?: ((section.number("stoppedAt") ?: 0.0) - (section.number("startedAt") ?: 0.0))).coerceAtLeast(0.0) / 1000
        } ?: result.number("durationMin")?.times(60)
        if (seconds == null) { unknown.add(key); continue }
        val cues = WorkoutCues(component)
        for (cue in cues.requiredCues(seconds.toLong())) {
            val workTime = cues.workSeconds(cue.seconds)
            if (workTime <= 0) continue
            val cueKey = when {
                cue.minute != null -> "bout:${cue.bout}:minute:${cue.minute}"
                cue.phase != null -> "bout:${cue.bout}:${cue.phase}"
                else -> "elapsed:$workTime"
            }
            for (field in required) {
                if (!(if (field == "watts") cue.power else cue.talk)) continue
                val recorded = samples.any { sample ->
                    val matches = when {
                        cue.minute != null -> sample.number("bout") == cue.bout?.toDouble() && sample.number("minute") == cue.minute.toDouble()
                        cue.phase != null -> sample.number("bout") == cue.bout?.toDouble() && sample.string("phase") == cue.phase
                        else -> (sample.number("cueSeconds") ?: sample.number("elapsedSeconds")) == workTime.toDouble()
                    }
                    matches && (if (field == "watts") sample.number("watts") != null else sample.talk())
                }
                add(OutcomeReference("cue", field, key, cueKey), component.name, recorded)
            }
        }
    }
    val values = outcomes.values.toList()
    return OfflineCompleteness(values, unknown, when {
        values.any { it.state == "missing" } -> "incomplete"
        unknown.isNotEmpty() -> "indeterminate"
        values.any { it.state == "unavailable" } -> "resolved-unavailable"
        else -> "complete"
    })
}

// Build the actual completion request from edited review state, then normalize
// the session duration exactly as the server does. Never invent a measurement.
internal fun WorkoutExecution.reviewCompleteness(
    actuals: Map<Int, ComponentProgress>, effort: Double?, data: WorkoutReviewData,
    unavailable: List<UnavailableOutcome>,
): OfflineCompleteness {
    val draft = progress.copy(components = actuals, sessionRpe = effort, unavailableMeasurements = unavailable)
    val end = finishedAtMs ?: data.now.wallMs
    val elapsed = if (finishedAtMs != null) elapsedMs else elapsedAt(data.now)
    val preview = copy(finishedAtMs = end, elapsedMs = elapsed, progressJson = apiJson.encodeToString(WorkoutProgress.serializer(), draft))
    val closed = data.sections.map { section ->
        if (section.stoppedAtMs != null) section else section.copy(stoppedAtMs = end, closedElapsedMs = section.elapsedAt(this, data.now))
    }
    val payload = preview.completionPayload(data.copy(sections = closed))
    val completion = payload.getValue("completion").jsonObject
    val timing = completion.getValue("timing").jsonObject
    val duration = (timing.number("activeDurationMs") ?: ((timing.number("stoppedAt") ?: 0.0) - (timing.number("startedAt") ?: 0.0))) / 60000
    return evaluateOfflineCompleteness(buildJsonObject {
        put("status", "completed")
        put("prescription", apiJson.parseToJsonElement(prescriptionJson))
        put("componentResults", payload.getValue("componentResults"))
        put("completion", JsonObject(completion + ("actualDurationMin" to JsonPrimitive(duration.roundToLong()))))
    })
}

internal fun reconcileUnavailable(values: List<UnavailableOutcome>, evaluation: OfflineCompleteness) =
    values.filter { value -> evaluation.outcomes.any { it.reference == value.reference && it.state != "recorded" } }
