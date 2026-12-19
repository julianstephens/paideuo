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
)

@Serializable
data class V2RuntimeBinding(
    val published: V2PublishedExecution,
    val seal: V2PublicationSeal,
)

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
            ?: error("This V2 prescription has no executable components.")
        require(components.isNotEmpty()) { "This V2 prescription has no executable components." }
        val seen = mutableSetOf<String>()
        components.forEach { raw ->
            val component = raw as? JsonObject ?: error("Invalid V2 component.")
            val key = component.string("key") ?: error("V2 component has no source identity.")
            require(key.isNotBlank() && seen.add(key))
            val position = items.size
            items.add(RuntimeComponent(member, component, key, "v2-component:$position", position))
        }
    }
    return items
}

/** Preserve full component prescriptions, but give the existing timer unique
 * local keys even when two contributions reuse the same source component. */
internal fun V2RuntimeBinding.prescriptionJson(): String {
    val items = components()
    val members = published.members.sortedBy { it.order }
    val first = members.first().prescriptionSnapshot
    val projected = JsonObject(first.toMutableMap().apply {
        put("title", JsonPrimitive(members.joinToString(" / ") { it.reviewTitle() }))
        if (members.map { it.prescriptionSnapshot.string("sessionType") }.distinct().size > 1)
            put("sessionType", JsonPrimitive("other"))
        if (members.size > 1) {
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
    require(execution.prescriptionJson == binding.prescriptionJson())
    val items = binding.components()
    val payload = execution.completionPayload(data)
    val actuals = (payload["componentResults"] as JsonArray).map { it as JsonObject }
    val completion = payload["completion"] as JsonObject
    val logs = (completion["aerobicMeasurements"] as JsonArray).map { it as JsonObject }
    val timing = completion["timing"] as JsonObject
    val sections = (timing["sections"] as JsonArray).map { it as JsonObject }
    val unavailable = (completion["unavailableMeasurements"] as? JsonArray).orEmpty().map { it as JsonObject }
    val byKey = items.associateBy { it.localKey }
    require((actuals + logs).all { it.string("componentKey")?.let { key -> key in byKey } == true })
    require(sections.all {
        val target = it["target"] as? JsonObject
        target != null && target.string("kind") == "component" && target.string("key")?.let { it in byKey } == true
    })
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
                    put("status", if (progress.status == ComponentStatus.Complete) "completed" else "skipped")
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
                        target.string("key")?.let(keys::get)?.let { key ->
                            JsonObject(section.toMutableMap().apply {
                                put("target", JsonObject(target.toMutableMap().apply { put("key", JsonPrimitive(key)) }))
                            })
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
