package cloud.cyborgdev.paideuo

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

// PMV2 staging is intentionally separate from the existing executable
// ScheduleWorkout and its V1 sessionId-based offline sync. Staged records
// must never be put into Room's executable session cache.
@Serializable
data class V2StagingEnvelope(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val executionEnabled: Boolean,
    val offlineSyncAuthority: String,
    val items: List<V2StagedWorkout>,
) {
    fun requireReadOnlyContract(): V2StagingEnvelope {
        require(schemaVersion == 2 && kind == "v2_execution_staging_collection")
        require(!executionEnabled && offlineSyncAuthority == "unverified")
        items.forEach { it.requireReadOnlyContract(programId) }
        return this
    }
}

@Serializable
data class V2StagedWorkout(
    val schemaVersion: Int,
    val kind: String,
    val state: String,
    val stagingId: String,
    val programId: String,
    val logicalKey: String,
    val hostIdentity: String,
    val plannedLocalDate: String,
    val timezone: String,
    val revision: Int,
    val members: List<V2StagedMember>,
    val executionEnabled: Boolean,
    val completionEnabled: Boolean,
    val offlineSyncAuthority: String,
) {
    fun requireReadOnlyContract(expectedProgramId: String) {
        require(schemaVersion == 2 && kind == "v2_execution_staging")
        require(state == "staged" && programId == expectedProgramId)
        require(stagingId.isNotBlank() && logicalKey.isNotBlank() && hostIdentity.isNotBlank())
        require(revision > 0 && members.isNotEmpty())
        require(!executionEnabled && !completionEnabled)
        require(offlineSyncAuthority == "unverified")
        require(members.distinctBy { it.contributionIdentity }.size == members.size)
    }
}

@Serializable
data class V2StagedMember(
    val contributionIdentity: String,
    val trackKey: String,
    val sourceRuleKey: String,
    val recurrenceOrdinal: Int,
    val prescriptionVersion: Int,
    val prescriptionSnapshot: JsonObject,
    val order: Int,
    val required: Boolean,
    val durationMinutes: Int? = null,
    val equipment: List<String>? = null,
)
