package cloud.cyborgdev.paideuo

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

/** Last *performed* recorded load, returned by the account-scoped server history endpoint. */
internal data class LastStrengthLoad(
    val date: String,
    val setNumber: Int,
    val weight: Double,
    val unit: String,
    val reps: String?,
) {
    val summary: String get() = "${weight.targetNumber()} $unit" +
        (reps?.takeIf { it.isNotBlank() }?.let { " · $it reps" } ?: "")

    companion object {
        fun fromHistory(response: JsonObject): List<LastStrengthLoad> =
            (response["sets"] as? JsonArray).orEmpty().mapNotNull { entry ->
                val item = entry as? JsonObject ?: return@mapNotNull null
                parse(item)
            }

        private fun parse(item: JsonObject): LastStrengthLoad? {
            val load = item["load"] as? JsonObject ?: return null
            val weight = (load["value"] as? JsonPrimitive)?.doubleOrNull ?: return null
            val unit = (load["unit"] as? JsonPrimitive)?.content ?: return null
            val date = (item["date"] as? JsonPrimitive)?.content ?: return null
            val ordinal = (item["setNumber"] as? JsonPrimitive)?.intOrNull ?: return null
            if (!weight.isFinite() || weight < 0 || unit.isBlank() || ordinal <= 0) return null
            return LastStrengthLoad(
                date, ordinal, weight, unit,
                (item["reps"] as? JsonPrimitive)?.content?.takeUnless { it == "null" },
            )
        }

        fun from(response: JsonObject): LastStrengthLoad? {
            val item = response["latest"] as? JsonObject ?: return null
            val load = item["load"] as? JsonObject ?: return null
            val weight = (load["value"] as? JsonPrimitive)?.doubleOrNull ?: return null
            val unit = (load["unit"] as? JsonPrimitive)?.content ?: return null
            val date = (item["date"] as? JsonPrimitive)?.content ?: return null
            val ordinal = (item["setNumber"] as? JsonPrimitive)?.intOrNull ?: return null
            if (!weight.isFinite() || weight < 0 || unit.isBlank() || ordinal <= 0) return null
            return LastStrengthLoad(
                date, ordinal, weight, unit,
                (item["reps"] as? JsonPrimitive)?.content?.takeUnless { it == "null" },
            )
        }
    }
}

internal fun distinctRecordedLoads(sets: List<StrengthSet>): List<String> = sets.mapNotNull { set ->
    set.load?.let { "${it.targetNumber()} ${set.unit.orEmpty()}".trim() }
}.distinct()

/** Linked definitions are authoritative; legacy components need an explicit load target. */
internal fun showStrengthLoadHistory(exerciseId: String?, isLoaded: Boolean?, hasPrescribedLoad: Boolean): Boolean =
    if (exerciseId != null) isLoaded == true else hasPrescribedLoad
