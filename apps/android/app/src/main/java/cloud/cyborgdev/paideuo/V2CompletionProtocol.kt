package cloud.cyborgdev.paideuo

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/**
 * Future V2 result protocol only. This intentionally has no Retrofit POST method
 * and no connection to WorkoutSync or Room's V1 sessionId execution queue.
 */
@Serializable
data class V2CompletionAttempt(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val executionId: String,
    val logicalKey: String,
    val executionRevision: Int,
    val attemptId: String,
    val operationId: String,
    val state: String,
    val snapshotHash: String,
    val finishedAt: String,
    val elapsedMs: Long,
    val componentResults: List<V2ComponentResultEvidence>,
)

@Serializable
data class V2ComponentResultEvidence(
    val componentKey: String,
    val contributionIdentity: String,
    val resultHash: String,
    // Future server requires the complete evidence that this hash protects.
    // Optional for backward-compatible parsing until cutover migration.
    val result: JsonObject? = null,
)

@Serializable
data class V2CompletionAck(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val executionId: String,
    val executionRevision: Int,
    val attemptId: String,
    val operationId: String,
    val snapshotHash: String,
    val status: String,
    val receiptId: String? = null,
    val confirmedComponents: List<V2ConfirmedComponent>? = null,
)

@Serializable
data class V2ConfirmedComponent(
    val componentKey: String,
    val resultHash: String,
)

internal enum class V2AttemptAckDecision { PRESERVE_LOCAL, SAFE_TO_MARK_SYNCED }

internal fun verifyV2CompletionAttempt(
    attempt: V2CompletionAttempt,
    published: V2PublishedExecution,
) {
    published.requireCutoverSafety()
    require(attempt.schemaVersion == 2 && attempt.kind == "v2_completion_attempt")
    require(attempt.programId == published.programId)
    require(attempt.executionId == published.executionId)
    require(attempt.logicalKey == published.logicalKey)
    require(attempt.executionRevision == published.revision)
    require(attempt.attemptId.isNotBlank() && attempt.operationId.isNotBlank())
    require(attempt.state == "finished" && attempt.elapsedMs >= 0 && attempt.finishedAt.isNotBlank())
    require(Regex("^[a-f0-9]{64}$").matches(attempt.snapshotHash))
    require(attempt.componentResults.isNotEmpty())
    val expected = published.members.associateBy { it.componentKey }
    require(attempt.componentResults.map { it.componentKey }.distinct().size == attempt.componentResults.size)
    attempt.componentResults.forEach { result ->
        require(expected[result.componentKey]?.contributionIdentity == result.contributionIdentity)
        require(Regex("^[a-f0-9]{64}$").matches(result.resultHash))
    }
}

internal fun verifyV2CompletionAck(
    attempt: V2CompletionAttempt,
    ack: V2CompletionAck,
    published: V2PublishedExecution,
): V2AttemptAckDecision {
    verifyV2CompletionAttempt(attempt, published)
    require(ack.schemaVersion == 2 && ack.kind == "v2_completion_ack")
    require(ack.programId == attempt.programId &&
        ack.executionId == attempt.executionId &&
        ack.executionRevision == attempt.executionRevision &&
        ack.attemptId == attempt.attemptId &&
        ack.operationId == attempt.operationId &&
        ack.snapshotHash == attempt.snapshotHash)
    require(ack.status in setOf("accepted", "replayed", "conflict", "rejected"))
    if (ack.status !in setOf("accepted", "replayed")) return V2AttemptAckDecision.PRESERVE_LOCAL
    if (ack.receiptId.isNullOrBlank()) return V2AttemptAckDecision.PRESERVE_LOCAL
    val saved = ack.confirmedComponents ?: return V2AttemptAckDecision.PRESERVE_LOCAL
    if (saved.map { it.componentKey }.distinct().size != saved.size ||
        saved.size != attempt.componentResults.size) return V2AttemptAckDecision.PRESERVE_LOCAL
    val savedByKey = saved.associateBy { it.componentKey }
    if (attempt.componentResults.any {
        savedByKey[it.componentKey]?.resultHash != it.resultHash
    }) return V2AttemptAckDecision.PRESERVE_LOCAL
    return V2AttemptAckDecision.SAFE_TO_MARK_SYNCED
}
