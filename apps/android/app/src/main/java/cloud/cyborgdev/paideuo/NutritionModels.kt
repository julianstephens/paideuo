package cloud.cyborgdev.paideuo

import java.math.BigDecimal
import java.math.RoundingMode
import java.time.LocalDate
import java.time.LocalTime
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.text.NumberFormat
import java.util.Locale
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal enum class NutritionMacro(val key: String, val label: String, val unit: String) {
    Calories("calories", "Calories", "kcal"),
    Protein("protein", "Protein", "g"),
    Carbs("carbohydrate", "Carbs", "g"),
    Fat("fat", "Fat", "g"),
}

internal enum class MealKind(val path: String) { Logged("consumed"), Planned("planned") }
internal val mealLabels = listOf("Breakfast", "Lunch", "Dinner", "Snack")

@Serializable
internal data class MealFood(
    val title: String,
    val serving: String,
    val bankId: String? = null,
    val macros: Map<String, Double> = emptyMap(),
    val servingSize: Double = 1.0,
    val servingUnit: String = "serving",
) {
    val validInline get() = title.isNotBlank() && title.trim().length <= 200 &&
        serving.isNotBlank() && serving.trim().length <= 200 &&
        servingUnit.isNotBlank() && servingUnit.trim().length <= 100 &&
        servingSize.isFinite() && servingSize in 0.0..1000.0 &&
        macros.all { (key, value) -> NutritionMacro.entries.any { it.key == key } && value.isFinite() && value in 0.0..1_000_000.0 }
}

internal data class MealEntry(
    val id: String,
    val kind: MealKind,
    val date: String,
    val food: MealFood,
    val quantity: Double,
    val meal: String?,
    val overrides: Map<String, String?>,
    val plannedId: String? = null,
    val consumedAt: String? = null,
    val canceled: Boolean = false,
    val order: Int = 0,
    val timezone: String? = null,
) {
    fun draft(logEaten: Boolean = false) = MealDraft(
        kind = if (logEaten) MealKind.Logged else kind,
        date = date,
        meal = meal.orEmpty(),
        quantity = nutritionInput(quantity),
        food = food,
        entryId = id.takeUnless { logEaten },
        originalDate = date.takeUnless { logEaten },
        plannedId = if (logEaten) id else plannedId,
        overrides = if (logEaten) emptyMap() else overrides,
        consumptionTime = if (logEaten) null else consumedAt?.let { timestamp ->
            runCatching { OffsetDateTime.parse(timestamp).atZoneSameInstant(timezone?.let(ZoneId::of) ?: ZoneId.systemDefault()).toLocalTime().toString() }.getOrNull()
        },
        originalConsumedAt = consumedAt.takeUnless { logEaten },
        entryTimezone = timezone,
    )
}

@Serializable
internal data class MealDraft(
    val date: String,
    val kind: MealKind = MealKind.Logged,
    val meal: String = "Snack",
    val quantity: String = "1",
    val food: MealFood? = null,
    val overrides: Map<String, String?> = emptyMap(),
    val entryId: String? = null,
    val originalDate: String? = null,
    val plannedId: String? = null,
    val consumptionTime: String? = null,
    val originalConsumedAt: String? = null,
    val entryTimezone: String? = null,
) {
    fun consumptionTimestamp(zone: ZoneId): String? {
        val time = consumptionTime?.takeIf { it.isNotEmpty() } ?: return null
        val local = LocalDateTime.of(LocalDate.parse(date), LocalTime.parse(time))
        val targetZone = entryTimezone?.let(ZoneId::of) ?: zone
        val original = originalConsumedAt?.let(OffsetDateTime::parse)
        if (original != null && original.atZoneSameInstant(targetZone).toLocalDateTime() == local) return originalConsumedAt
        val offsets = targetZone.rules.getValidOffsets(local)
        require(offsets.isNotEmpty()) { "Choose a valid local time; the clock skips this time." }
        return local.atOffset(offsets.first()).format(DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ssXXX", Locale.ROOT))
    }
    val validTime get() = kind != MealKind.Logged || runCatching { consumptionTimestamp(ZoneId.systemDefault()) }.isSuccess
    val servingCount get() = nutritionDecimal(quantity, 1000)
    val valid get() = validTime && food != null &&
        (entryId != null || plannedId != null || food.bankId != null || food.validInline) && servingCount != null && meal.trim().length <= 100 &&
        overrides.values.all { it == null || nutritionDecimal(it, 1_000_000) != null }

    fun body(operationId: String, externalId: String, now: OffsetDateTime, zone: ZoneId): JsonObject {
        check(valid) { "Check the portion and macro values." }
        return buildJsonObject {
            put("operationId", operationId)
            if (entryId == null) put("externalId", externalId) else put("id", entryId)
            put("data", buildJsonObject {
                put("date", date)
                put("quantity", JsonPrimitive(checkNotNull(servingCount)))
                if (meal.isNotBlank()) put("meal", meal.trim())
                else if (entryId != null) put("meal", JsonNull)
                put("overrides", buildJsonObject {
                    overrides.forEach { (key, value) ->
                        put(key, if (value == null) JsonNull else JsonPrimitive(checkNotNull(nutritionDecimal(value, 1_000_000))))
                    }
                })
                if (entryId == null) {
                    put("source", buildJsonObject {
                        when {
                            plannedId != null -> put("kind", "planned")
                            food?.bankId != null -> {
                                put("kind", "bank")
                                put("foodId", food.bankId)
                            }
                            else -> {
                                val inline = checkNotNull(food)
                                put("kind", "inline")
                                put("food", buildJsonObject {
                                    put("title", inline.title.trim())
                                    put("serving", buildJsonObject {
                                        put("description", inline.serving.trim())
                                        put("size", inline.servingSize)
                                        put("unit", inline.servingUnit.trim())
                                    })
                                    put("macros", buildJsonObject {
                                        inline.macros.forEach { (key, value) -> put(key, value) }
                                    })
                                })
                            }
                        }
                    })
                    if (plannedId != null) put("plannedId", plannedId)
                    else {
                        put("timezone", zone.id)
                        val localNow = now.atZoneSameInstant(zone)
                        if (kind == MealKind.Logged && consumptionTime == null && date == localNow.toLocalDate().toString()) {
                            put("consumedAt", localNow.format(DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ssXXX", Locale.ROOT)))
                        }
                    }
                } else if (kind == MealKind.Logged && originalDate != date && consumptionTime == null) {
                    put("consumedAt", JsonNull)
                }
                if (kind == MealKind.Logged && consumptionTime != null) {
                    val timestamp = consumptionTimestamp(zone)
                    if (timestamp != null) put("consumedAt", timestamp)
                    else if (entryId != null) put("consumedAt", JsonNull)
                }
            })
        }
    }
}

internal fun nutritionDecimal(value: String, max: Int): BigDecimal? =
    value.trim().replace(',', '.').takeIf { it.matches(Regex("""[0-9]{0,7}(\.[0-9]{0,3})?""")) }
        ?.toBigDecimalOrNull()?.takeIf { it.signum() >= 0 && it <= max.toBigDecimal() }

internal fun nutritionInput(value: Double): String = value.toBigDecimal().stripTrailingZeros().toPlainString()

internal fun nutritionNumber(value: BigDecimal): String = NumberFormat.getNumberInstance().apply {
    maximumFractionDigits = 3
}.format(value)

internal fun mealAmount(
    macro: NutritionMacro,
    food: MealFood,
    quantity: BigDecimal?,
    overrides: Map<String, String?>,
): BigDecimal? =
    if (macro.key in overrides) overrides[macro.key]?.let { nutritionDecimal(it, 1_000_000) }
    else food.macros[macro.key]?.let { amount -> quantity?.multiply(amount.toBigDecimal())?.setScale(3, RoundingMode.HALF_UP) }

internal fun mealTime(value: String?, timezone: String? = null): String? = value?.let {
    runCatching {
        val timestamp = OffsetDateTime.parse(it)
        val local = if (timezone == null) timestamp.toLocalTime() else timestamp.atZoneSameInstant(ZoneId.of(timezone)).toLocalTime()
        local.format(DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT))
    }.getOrNull()
}

internal data class MealMacroTotal(val subtotal: Double?, val knownCount: Int)

internal data class MealsDay(
    val date: LocalDate,
    val logged: List<MealEntry>,
    val planned: List<MealEntry>,
    val targets: Map<NutritionMacro, Double>,
    val consumedTotals: Map<NutritionMacro, MealMacroTotal>,
    val consumedCount: Int,
    val hasProgramTarget: Boolean,
)
