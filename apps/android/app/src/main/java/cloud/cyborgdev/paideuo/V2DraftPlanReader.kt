package cloud.cyborgdev.paideuo

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull

/** Audited V2 draft planning, deliberately separate from executable calendar sessions. */
internal data class V2PlanCycle(
    val key: String,
    val kind: String,
    val durationDays: Int,
)

internal data class V2PlanContribution(
    val identity: String,
    val trackKey: String,
    val plannedLocalDate: String?,
    val title: String?,
)

internal data class V2DraftPlanReview(
    val programId: String,
    val revisionCount: Int,
    val stateHash: String,
    val cycles: List<V2PlanCycle>,
    val trackKeys: List<String>,
    val protectedRelativeDays: List<Pair<String, Int>>,
    val contributions: List<V2PlanContribution>,
    val conflictCodes: List<String> = emptyList(),
    val executable: Boolean = false,
    val canRecordCompletion: Boolean = false,
)

private fun JsonObject.stringField(key: String): String =
    (get(key) as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }
        ?: throw IllegalArgumentException("Missing V2 plan field: $key")

private fun JsonObject.intField(key: String): Int =
    (get(key) as? JsonPrimitive)?.intOrNull
        ?: throw IllegalArgumentException("Invalid V2 plan count: $key")

private fun JsonObject.objectField(key: String): JsonObject =
    get(key) as? JsonObject
        ?: throw IllegalArgumentException("Invalid V2 plan object: $key")

private fun JsonObject.arrayField(key: String): List<JsonObject> =
    (get(key) as? JsonArray)?.map {
        it as? JsonObject ?: throw IllegalArgumentException("Invalid V2 plan item: $key")
    } ?: throw IllegalArgumentException("Invalid V2 plan list: $key")

private fun JsonObject.falseField(key: String) {
    require((get(key) as? JsonPrimitive)?.booleanOrNull == false) {
        "V2 planning response cannot grant authority: $key"
    }
}

private val civilDatePattern = Regex("^\\d{4}-\\d{2}-\\d{2}$")
private fun validDate(date: String) = civilDatePattern.matches(date) && runCatching {
    java.time.LocalDate.parse(date)
}.isSuccess

/** Reject contradictory or executable server evidence before exposing any plan items. */
internal fun inspectV2DraftPlan(
    expectedProgramId: String,
    source: JsonObject,
): V2DraftPlanReview {
    require(source.intField("schemaVersion") == 2)
    require(source.stringField("kind") == "v2_program_revision_state")
    require(source.stringField("programId") == expectedProgramId)
    source.falseField("importable")
    source.falseField("executionEnabled")
    source.falseField("completionEnabled")
    require(source.stringField("offlineSyncAuthority") == "unverified")
    val hash = source.stringField("stateHash")
    require(hash.matches(Regex("^[a-f0-9]{64}$")))
    val revisions = source.intField("revisionCount")
    require(revisions >= 1)
    val receipts = source.arrayField("receipts")
    require(receipts.size == revisions - 1)

    val model = source.objectField("model")
    require(model.intField("modelVersion") == 2)
    require(model.stringField("programKey") == expectedProgramId)
    val cycles = model.arrayField("cycles").map {
        val duration = it.intField("durationDays")
        require(duration > 0)
        V2PlanCycle(it.stringField("key"), it.stringField("kind"), duration)
    }
    require(cycles.map { it.key }.distinct().size == cycles.size)
    val byCycle = cycles.associateBy { it.key }
    val tracks = model.arrayField("tracks").map { it.stringField("key") }
    require(tracks.distinct().size == tracks.size)
    val protectedDays = model.arrayField("relativeDays").filter {
        (it["protectedRest"] as? JsonPrimitive)?.booleanOrNull == true
    }.map {
        val cycleKey = it.stringField("cycleKey")
        val day = it.intField("dayIndex")
        require(day in 1..(byCycle[cycleKey]?.durationDays ?: 0))
        require(it.stringField("kind") == "rest")
        cycleKey to day
    }
    val contributions = model.arrayField("contributions").map {
        val trackKey = it.stringField("trackKey")
        require(trackKey in tracks)
        val identity = "$trackKey:${it.stringField("ruleKey")}:${it.intField("ordinal")}"
        val planned = (it["plannedLocalDate"] as? JsonPrimitive)?.content
            ?.takeUnless { value -> value == "null" || value.isBlank() }
        require(planned == null || validDate(planned))
        val title = (it["prescriptionSnapshot"] as? JsonObject)
            ?.get("title")?.let { value -> (value as? JsonPrimitive)?.content }
        V2PlanContribution(identity, trackKey, planned, title)
    }
    require(contributions.map { it.identity }.distinct().size == contributions.size)
    return V2DraftPlanReview(
        programId = expectedProgramId,
        revisionCount = revisions,
        stateHash = hash,
        cycles = cycles,
        trackKeys = tracks,
        protectedRelativeDays = protectedDays,
        contributions = contributions,
    )
}

/** Read-only consumer; no calendar cache updates, V1 conversion, or workout execution. */
internal class V2DraftPlanReader(private val api: PaideuoApi) {
    suspend fun inspect(programId: String, token: String): V2DraftPlanReview {
        require(programId.isNotBlank())
        return inspectV2DraftPlan(programId, api.v2DraftPlanState(token, programId))
    }
}
