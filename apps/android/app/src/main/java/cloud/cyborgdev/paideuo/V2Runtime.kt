package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot
import java.math.BigDecimal
import java.security.MessageDigest
import java.time.Instant
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// Runtime authority is a separate server decision. The original sealed
// publication (including its historical flags) is never rewritten.
@Serializable
data class V2RuntimeAccess(
    val programId: String,
    val enabled: Boolean,
    val completedExecutionIds: List<String>,
    val authorityVersion: Long? = null,
    val basisHash: String? = null,
    val publicationReceiptId: String? = null,
)

@Serializable
data class V2RuntimeBinding(
    val published: V2PublishedExecution,
    val seal: V2PublicationSeal,
)

internal fun authorizedV2Binding(
    access: V2RuntimeAccess, envelope: V2PublishedExecutionEnvelope,
    programId: String, executionId: String, expectedDate: String? = null, expectedSeal: String? = null,
): V2RuntimeBinding {
    check(access.programId == programId && access.enabled && executionId !in access.completedExecutionIds) {
        "This workout is not available to start."
    }
    inspectV2PublishedPlan(programId, envelope, emptyList())
    require(access.completedExecutionIds.distinct().size == access.completedExecutionIds.size &&
        access.completedExecutionIds.all { id -> envelope.items.any { it.executionId == id } })
    val published = envelope.items.single { it.executionId == executionId }
    val seal = envelope.seals.single { it.executionId == executionId }
    check(expectedDate == null || published.plannedLocalDate == expectedDate) { "Refresh this workout before starting." }
    check(expectedSeal == null || seal.snapshotHash == expectedSeal) { "Refresh this workout before starting." }
    return V2RuntimeBinding(published, seal).also { it.prescriptionJson() }
}

internal fun CachedWorkout.downloadedV2Binding(): V2RuntimeBinding {
    check(status == "planned" && sessionId.startsWith("v2-runtime:"))
    val binding = apiJson.decodeFromString<V2RuntimeBinding>(
        checkNotNull(v2BindingJson) { "Connect and refresh this workout before starting offline." },
    )
    val published = binding.published
    check(sessionId == v2RuntimeSessionId(published.executionId) && date == published.plannedLocalDate &&
        revision == "v2-runtime:${published.programId}:${binding.seal.snapshotHash}")
    binding.prescriptionJson()
    return binding
}

// A cached calendar row alone is not authorization to execute a sealed workout.
internal fun CachedWorkout.canStartFromCache(): Boolean =
    if (sessionId.startsWith("v2-runtime:")) runCatching { downloadedV2Binding() }.isSuccess
    else prescriptionJson != null && revision != null

// Online start is an explicit acquisition of current authority, not a cached start.
internal fun CachedWorkout.canStartOnline(): Boolean =
    status == "planned" && sessionId.startsWith("v2-runtime:") &&
        revision?.split(":")?.let { it.size == 3 && it[0] == "v2-runtime" } == true

internal fun v2RuntimeSessionId(executionId: String) = "v2-runtime:$executionId"
internal val WorkoutExecution.isV2Runtime get() = sessionId.startsWith("v2-runtime:")

private data class RuntimeComponent(
    val member: V2PublishedMember, val source: JsonObject, val sourceKey: String,
    val localKey: String, val position: Int,
)

private fun V2RuntimeBinding.components(): List<RuntimeComponent> {
    published.requireCutoverSafety()
    require(seal.executionId == published.executionId && seal.snapshotHash.matches(Regex("[a-f0-9]{64}")))
    val items = mutableListOf<RuntimeComponent>()
    published.members.sortedBy { it.order }.forEach { member ->
        val components = member.prescriptionSnapshot["components"] as? JsonArray
            ?: error("This prescription has no executable components.")
        val seen = mutableSetOf<String>()
        components.forEach { raw ->
            val component = raw as? JsonObject ?: error("Invalid workout component.")
            val key = component.string("key") ?: error("Workout component has no source identity.")
            require(key.isNotBlank() && seen.add(key))
            val position = items.size
            items.add(RuntimeComponent(member, component, key, "v2-component:$position", position))
        }
    }
    return items
}

/** Preserve full component prescriptions, but give the existing timer unique
 * local keys even when two contributions reuse the same source component. */
internal fun V2RuntimeBinding.prescriptionJson(aggregateOptional: Boolean = true): String {
    val items = components()
    val members = published.members.sortedBy { it.order }
    val first = members.first().prescriptionSnapshot
    val projected = JsonObject(first.toMutableMap().apply {
        put("title", JsonPrimitive(members.joinToString(" / ") { it.reviewTitle() }))
        if (members.map { it.prescriptionSnapshot.string("sessionType") }.distinct().size > 1)
            put("sessionType", JsonPrimitive("other"))
        if (members.size > 1) {
            if (members.map { it.prescriptionSnapshot["trainingPeriod"] }.distinct().size > 1)
                remove("trainingPeriod")
            put("description", JsonPrimitive(members.mapNotNull { it.prescriptionSnapshot.string("description") }.joinToString("\n")))
            put("notes", JsonPrimitive(members.mapNotNull { it.prescriptionSnapshot.string("notes") }.joinToString("\n")))
            for (key in listOf("plannedDurationMin", "plannedDurationMax")) {
                val durations = members.map { it.prescriptionSnapshot.string(key)?.toLongOrNull() }
                put(key, if (durations.all { it != null }) JsonPrimitive(durations.filterNotNull().sum()) else JsonNull)
            }
            for (key in listOf("plannedRpeMin", "plannedRpeMax", "plannedIntensity")) {
                if (members.map { it.prescriptionSnapshot[key] }.distinct().size > 1) put(key, JsonNull)
            }
        }
        val optional = members.all { !it.required || it.prescriptionSnapshot.string("optional") == "true" }
        if (aggregateOptional && optional != (first.string("optional") == "true")) put("optional", JsonPrimitive(optional))
        put("requiredMeasurements", JsonArray(members.flatMap {
            (it.prescriptionSnapshot["requiredMeasurements"] as? JsonArray).orEmpty()
        }.distinct()))
        put("components", JsonArray(items.map { item ->
            JsonObject(item.source.toMutableMap().apply {
                put("key", JsonPrimitive(item.localKey))
                if (!item.member.required) put("optional", JsonPrimitive(true))
                (get("routine") as? JsonObject)?.let { routine ->
                    put("routine", JsonObject(routine.toMutableMap().apply {
                        put("id", JsonPrimitive("v2-routine:${item.member.order}:${routine.string("id")}"))
                    }))
                }
            })
        }))
    })
    // Validate against the existing generated timer model before persisting.
    apiJson.decodeFromString<PrescriptionSnapshot>(projected.toString())
    return projected.toString()
}

// Match the backend's recursively sorted JSON serializer, including normalizing
// integral Double values (e.g. 5.0 -> 5). Recorded numbers are finite and bounded.
internal fun canonicalV2Result(value: JsonElement): String = when (value) {
    is JsonObject -> value.entries.sortedBy { it.key }.joinToString(",", "{", "}") {
        JsonPrimitive(it.key).toString() + ":" + canonicalV2Result(it.value)
    }
    is JsonArray -> value.joinToString(",", "[", "]") { canonicalV2Result(it) }
    is JsonPrimitive -> if (value.isString || value == JsonNull || value.content in setOf("true", "false")) {
        value.toString()
    } else {
        val number = BigDecimal(value.content).stripTrailingZeros()
        if (number.signum() == 0) "0"
        else {
            val exponent = number.precision() - number.scale() - 1
            if (exponent in -6..20) number.toPlainString()
            else number.movePointLeft(exponent).toPlainString() + "e" +
                (if (exponent >= 0) "+" else "") + exponent
        }
    }
}

internal fun v2ResultDigest(value: JsonElement): String = MessageDigest.getInstance("SHA-256")
    .digest(canonicalV2Result(value).toByteArray(Charsets.UTF_8))
    .joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }

private fun JsonObject.remapKey(sourceKey: String) =
    JsonObject(toMutableMap().apply { put("componentKey", JsonPrimitive(sourceKey)) })

/** Convert the existing review's real measurements into member-attributed
 * evidence. Session-level timing/notes are shared; per-component actuals,
 * samples, timing sections and dispositions are partitioned by source member. */
internal fun buildV2RuntimeAttempt(execution: WorkoutExecution, data: WorkoutReviewData): V2CompletionAttempt {
    val binding = checkNotNull(execution.progress.v2Runtime)
    val published = binding.published
    require(execution.isV2Runtime && execution.sessionId == v2RuntimeSessionId(published.executionId))
    require(execution.state == ExecutionState.finished && !execution.progress.reviewing)
    require(execution.prescriptionJson == binding.prescriptionJson() ||
        execution.prescriptionJson == binding.prescriptionJson(aggregateOptional = false))
    val items = binding.components()
    val payload = execution.completionPayload(data)
    val declared = (payload["componentExecutions"] as? JsonArray).orEmpty()
    require(declared.isEmpty() || declared.size == items.size)
    val actuals = (payload["componentResults"] as JsonArray).map { it as JsonObject }
    val completion = payload["completion"] as JsonObject
    val logs = (completion["aerobicMeasurements"] as JsonArray).map { it as JsonObject }
    val timing = completion["timing"] as JsonObject
    val sections = (timing["sections"] as JsonArray).map { it as JsonObject }
    val unavailable = (completion["unavailableMeasurements"] as? JsonArray).orEmpty().map { it as JsonObject }
    val byKey = items.associateBy { it.localKey }
    require((actuals + logs).all { it.string("componentKey")?.let { key -> key in byKey } == true })
    // Resolve a timer target through the exact member and round. Two members
    // can reuse the same Library routine ID without sharing evidence.
    fun routineTargets(item: RuntimeComponent): Pair<String, String>? {
        val routine = item.source["routine"] as? JsonObject ?: return null
        val id = checkNotNull(routine.string("id"))
        return "v2-routine:${item.member.order}:$id" to id
    }
    fun sourceTarget(target: JsonObject, candidates: List<RuntimeComponent>): JsonObject? =
        when (target.string("kind")) {
            "component" -> candidates.singleOrNull { it.localKey == target.string("key") }?.let {
                JsonObject(target.toMutableMap().apply { put("key", JsonPrimitive(it.sourceKey)) })
            }
            "routine" -> candidates.filter {
                routineTargets(it)?.first == target.string("id") &&
                    (it.source["routine"] as? JsonObject)?.string("round") == target.string("round")
            }.takeIf { it.isNotEmpty() }?.let { matches ->
                val ids = matches.map { checkNotNull(routineTargets(it)).second }.distinct()
                require(ids.size == 1 && matches.map { it.member.componentKey }.distinct().size == 1)
                JsonObject(target.toMutableMap().apply { put("id", JsonPrimitive(ids.single())) })
            }
            else -> null
        }
    require(sections.all { sourceTarget(it["target"] as JsonObject, items) != null })
    require(unavailable.all {
        val measurement = it["measurement"] as? JsonObject
        measurement != null && (measurement.string("scope") == "session" || measurement.string("componentKey")?.let { it in byKey } == true)
    })
    val evidence = published.members.sortedBy { it.order }.map { member ->
        val local = items.filter { it.member.componentKey == member.componentKey }
        val keys = local.associate { it.localKey to it.sourceKey }
        val result = buildJsonObject {
            put("kind", "v2_workout_member_result")
            put("components", JsonArray(local.map { item ->
                val progress = execution.progress.component(item.position)
                require(progress.status != ComponentStatus.Pending)
                buildJsonObject {
                    put("componentKey", item.sourceKey)
                    val status = progress.outcome?.status?.legacyStatus ?: progress.status
                    put("status", if (status == ComponentStatus.Complete) "completed" else "skipped")
                    progress.outcome?.let { put("execution", it.wire()) }
                    actuals.singleOrNull { it.string("componentKey") == item.localKey }?.let {
                        put("actual", it.remapKey(item.sourceKey))
                    }
                }
            }))
            put("completion", JsonObject(completion.toMutableMap().apply {
                put("aerobicMeasurements", JsonArray(logs.mapNotNull { log ->
                    log.string("componentKey")?.let(keys::get)?.let { log.remapKey(it) }
                }))
                put("timing", JsonObject(timing.toMutableMap().apply {
                    put("sections", JsonArray(sections.mapNotNull { section ->
                        val target = section["target"] as JsonObject
                        sourceTarget(target, local)?.let { source ->
                            JsonObject(section.toMutableMap().apply { put("target", source) })
                        }
                    }))
                }))
                if ("unavailableMeasurements" in this) put("unavailableMeasurements", JsonArray(unavailable.mapNotNull { item ->
                    val measurement = item["measurement"] as JsonObject
                    if (measurement.string("scope") == "session") item
                    else measurement.string("componentKey")?.let(keys::get)?.let { key ->
                        JsonObject(item.toMutableMap().apply { put("measurement", measurement.remapKey(key)) })
                    }
                }))
            }))
        }
        V2ComponentResultEvidence(member.componentKey, member.contributionIdentity, v2ResultDigest(result), result)
    }
    return V2CompletionAttempt(
        2, "v2_completion_attempt", published.programId, published.executionId, published.logicalKey,
        published.revision, execution.id, "complete:${execution.id}", "finished", binding.seal.snapshotHash,
        Instant.ofEpochMilli(checkNotNull(execution.finishedAtMs)).toString(), execution.elapsedMs, evidence,
    ).also { verifyV2CompletionAttempt(it, published) }
}

/** Always send the original durable attempt. A missing response or invalid
 * acknowledgement leaves both the journal and the reviewed workout intact. */
internal class V2RuntimeSync(private val api: PaideuoApi, private val executions: ExecutionRepository) {
    suspend fun submit(account: ExecutionAccount, id: String, token: String) {
        val execution = checkNotNull(executions.read(account, id))
        check(execution.isV2Runtime)
        if (execution.state == ExecutionState.synced) return
        val binding = checkNotNull(execution.progress.v2Runtime)
        val row = executions.stageV2(account, id)
        val attempt = apiJson.decodeFromString<V2CompletionAttempt>(row.payloadJson)
        check(row.attemptId == attempt.attemptId && row.operationId == attempt.operationId &&
            attempt.snapshotHash == binding.seal.snapshotHash)
        verifyV2CompletionAttempt(attempt, binding.published)
        check(attempt.componentResults.all { it.result != null && v2ResultDigest(it.result) == it.resultHash })
        val ack = api.v2SubmitCompletion(token, attempt.programId, attempt.executionId, attempt)
        executions.acknowledgeV2(account, id, ack)
    }
}

