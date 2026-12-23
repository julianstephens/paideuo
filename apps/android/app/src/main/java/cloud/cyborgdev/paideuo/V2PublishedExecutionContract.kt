package cloud.cyborgdev.paideuo

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

// Immutable V2 publication contract. Runtime authorization is separate;
// V2 workouts do not use V1 WorkoutSync, calendar API, or Health Connect.
@Serializable
data class V2PublishedExecution(
    val schemaVersion: Int,
    val kind: String,
    val state: String,
    val programId: String,
    val executionId: String,
    val stagingId: String,
    val logicalKey: String,
    val hostIdentity: String,
    val plannedLocalDate: String,
    val timezone: String,
    val revision: Int,
    val offlineSyncAuthority: String,
    val executionEnabled: Boolean,
    val completionEnabled: Boolean,
    val members: List<V2PublishedMember>,
) {
    fun requireCutoverSafety(): V2PublishedExecution {
        require(schemaVersion == 2 && kind == "v2_published_execution")
        require(state == "published" && revision > 0)
        require(programId.isNotBlank() && executionId.isNotBlank() && stagingId.isNotBlank())
        require(logicalKey.isNotBlank() && hostIdentity.isNotBlank())
        require(executionId != stagingId && executionId != logicalKey && executionId != hostIdentity)
        require(plannedLocalDate.isNotBlank() && timezone.isNotBlank())
        require(!executionEnabled && !completionEnabled && offlineSyncAuthority == "unverified")
        require(members.isNotEmpty())
        require(members.all { it.contributionIdentity.isNotBlank() && it.componentKey.isNotBlank() &&
            it.prescriptionVersion > 0 && it.recurrenceOrdinal > 0 && it.order >= 0 })
        require(members.map { it.componentKey }.distinct().size == members.size)
        require(members.map { it.contributionIdentity }.distinct().size == members.size)
        require(members.map { it.order }.distinct().size == members.size)
        return this
    }
}

@Serializable
data class V2PublishedMember(
    val contributionIdentity: String,
    val componentKey: String,
    val trackKey: String,
    val sourceRuleKey: String,
    val recurrenceOrdinal: Int,
    val prescriptionVersion: Int,
    val prescriptionSnapshot: JsonObject,
    val order: Int,
    val required: Boolean,
)

internal enum class V2ReconciliationDecision {
    OBSERVE_ONLY, PRESERVE_LOCAL, REJECT
}

internal fun reconcileV2Published(
    previous: V2PublishedExecution?,
    incoming: V2PublishedExecution,
    local: List<WorkoutExecution>,
): V2ReconciliationDecision {
    incoming.requireCutoverSafety()
    if (previous != null) {
        previous.requireCutoverSafety()
        if (previous.executionId != incoming.executionId ||
            previous.programId != incoming.programId ||
            previous.logicalKey != incoming.logicalKey ||
            previous.stagingId != incoming.stagingId ||
            incoming.revision < previous.revision
        ) return V2ReconciliationDecision.REJECT
    }
    val attempts = local.filter { it.sessionId == v2RuntimeSessionId(incoming.executionId) }
    // Preserve locally recorded attempts even if a remote change rearranges
    // components or dates. Their original prescriptionJson is evidence.
    if (attempts.any { it.state != ExecutionState.synced }) return V2ReconciliationDecision.PRESERVE_LOCAL
    if (previous != null && attempts.isNotEmpty() &&
        (previous.plannedLocalDate != incoming.plannedLocalDate ||
         previous.members != incoming.members)
    ) return V2ReconciliationDecision.PRESERVE_LOCAL
    return V2ReconciliationDecision.OBSERVE_ONLY
}

