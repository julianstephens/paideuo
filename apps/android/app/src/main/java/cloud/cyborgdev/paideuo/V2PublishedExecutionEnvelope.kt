package cloud.cyborgdev.paideuo

import kotlinx.serialization.Serializable

// A read-only collection of V2 programming snapshots. None may be inserted
// into CachedWorkout/WorkoutExecution or sent through the V1 completion API.
@Serializable
data class V2PublishedExecutionEnvelope(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val executionEnabled: Boolean,
    val completionEnabled: Boolean,
    val offlineSyncAuthority: String,
    val items: List<V2PublishedExecution>,
    val seals: List<V2PublicationSeal> = emptyList(),
) {
    fun requireReadOnlyContract(): V2PublishedExecutionEnvelope {
        require(schemaVersion == 2 && kind == "v2_published_execution_collection")
        require(programId.isNotBlank())
        require(!executionEnabled && !completionEnabled && offlineSyncAuthority == "unverified")
        items.forEach {
            it.requireCutoverSafety()
            require(it.programId == programId)
        }
        require(items.map { it.executionId }.distinct().size == items.size)
        require(items.map { it.logicalKey }.distinct().size == items.size)
        return this
    }
}

