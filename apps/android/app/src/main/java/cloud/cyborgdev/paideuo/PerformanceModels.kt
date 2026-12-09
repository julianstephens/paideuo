package cloud.cyborgdev.paideuo

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** Shared wire contract for the canonical Plan-owned performance measurement domain. */
@Serializable
data class PerformanceField(
    val key: String,
    val label: String,
    val type: String,
    val required: Boolean,
    val unit: String? = null,
    val min: Double? = null,
    val max: Double? = null,
    val step: Double? = null,
    val choices: List<String>? = null,
    val help: String? = null,
)

@Serializable
data class PerformanceDefinition(
    val id: String,
    val slug: String,
    val version: Int,
    val name: String,
    val description: String = "",
    val instructions: String = "",
    val category: String = "other",
    val source: String = "system",
    val ownerId: String? = null,
    val status: String = "published",
    val fields: List<PerformanceField>,
)

@Serializable
data class PerformanceCatalog(
    val definitions: List<PerformanceDefinition>,
    val schemaVersion: Int,
)

@Serializable
data class PerformanceRecord(
    val id: String,
    val definitionId: String,
    val definitionVersion: Int,
    val definitionSnapshot: PerformanceDefinition? = null,
    val recordedAt: String,
    val localDate: String? = null,
    val notes: String? = null,
    val values: JsonObject,
)

@Serializable
data class PerformanceRecords(
    val records: List<PerformanceRecord>,
    val nextCursor: String? = null,
    val hasMore: Boolean = false,
)

@Serializable
data class PerformanceLatest(val record: PerformanceRecord? = null)

@Serializable
data class PerformanceWrite(
    val definitionId: String,
    val recordedAt: String,
    val localDate: String,
    val values: JsonObject,
    val notes: String? = null,
    val operationId: String,
)

/** The immutable definition snapshot travels with a durable unsynced observation. */
@Serializable
internal data class PendingPerformance(val definition: PerformanceDefinition, val write: PerformanceWrite)
