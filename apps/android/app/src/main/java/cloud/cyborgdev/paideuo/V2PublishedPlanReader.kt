package cloud.cyborgdev.paideuo

import java.time.LocalDate
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

@Serializable
data class V2PublicationSeal(val executionId: String, val snapshotHash: String)

@Serializable
data class V2PublishedProgram(val programId: String, val name: String, val publishedCount: Int)

@Serializable
data class V2PublishedProgramIndex(
    val schemaVersion: Int,
    val kind: String,
    val ownerId: String,
    val programs: List<V2PublishedProgram>,
    val unresolvedRecordCount: Int,
    val executionEnabled: Boolean,
    val completionEnabled: Boolean,
    val offlineSyncAuthority: String,
) {
    fun requireOwner(expected: String): V2PublishedProgramIndex {
        require(schemaVersion == 2 && kind == "v2_published_program_index")
        require(ownerId == expected && expected.isNotBlank())
        require(!executionEnabled && !completionEnabled && offlineSyncAuthority == "unverified")
        require(unresolvedRecordCount >= 0)
        require(programs.all { it.programId.isNotBlank() && it.name.isNotBlank() && it.publishedCount >= 0 })
        require(programs.map { it.programId }.distinct().size == programs.size)
        return this
    }
}

internal data class V2PublishedReview(
    val items: List<V2PublishedExecution>,
    val conflictingAttemptCount: Int,
    val runtime: V2RuntimeAccess? = null,
)

internal fun inspectV2PublishedPlan(
    programId: String,
    envelope: V2PublishedExecutionEnvelope,
    attempts: List<V2OfflineAttempt>,
): V2PublishedReview {
    envelope.requireReadOnlyContract()
    require(envelope.programId == programId)
    val items = envelope.items
    val seals = envelope.seals.associateBy { it.executionId }
    require(seals.size == envelope.seals.size && seals.keys == items.map { it.executionId }.toSet())
    require(seals.values.all { Regex("^[a-f0-9]{64}$").matches(it.snapshotHash) })
    require(items.map { it.stagingId }.distinct().size == items.size)
    val members = items.flatMap { it.members }
    require(members.map { it.componentKey }.distinct().size == members.size)
    require(members.map { it.contributionIdentity }.distinct().size == members.size)
    require(members.all { it.trackKey.isNotBlank() && it.sourceRuleKey.isNotBlank() })
    items.forEach { require(LocalDate.parse(it.plannedLocalDate).toString() == it.plannedLocalDate) }
    val byId = items.associateBy { it.executionId }
    val conflicts = attempts.count { row ->
        val item = byId[row.executionId]
        if (item == null) true else runCatching {
            val attempt = apiJson.decodeFromString<V2CompletionAttempt>(row.payloadJson)
            verifyV2CompletionAttempt(attempt, item)
            require(row.programId == programId && row.attemptId == attempt.attemptId &&
                row.operationId == attempt.operationId &&
                attempt.snapshotHash == seals.getValue(item.executionId).snapshotHash)
        }.isFailure
    }
    return V2PublishedReview(items.sortedWith(compareBy({ it.plannedLocalDate }, { it.logicalKey })), conflicts)
}

private fun JsonObject.explicitString(key: String): String? =
    (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

internal fun V2PublishedMember.reviewTitle(): String =
    prescriptionSnapshot.explicitString("title")?.takeIf { it.isNotBlank() } ?: sourceRuleKey

internal fun V2PublishedMember.reviewActivity(): String? =
    when (prescriptionSnapshot.explicitString("type")) {
        "workout" -> "Training"
        "rest" -> "Rest"
        "recovery" -> "Recovery"
        else -> if ("type" in prescriptionSnapshot) null else when (prescriptionSnapshot.explicitString("sessionType")) {
            "rest" -> "Rest"
            "climbing", "strength", "conditioning", "mobility", "other" -> "Training"
            else -> null
        }
    }

internal fun V2PublishedMember.reviewRecoveryAssignment(): String? =
    when ((prescriptionSnapshot["recoveryAssignment"] as? JsonObject)?.explicitString("kind")) {
        "reusable" -> "Reusable recovery assignment"
        "one_off" -> "One-off recovery assignment"
        else -> null
    }

