package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
data class StrengthSet(val load: Double?, val unit: String?, val reps: String?, val rpe: Double?) {
    internal fun isValid() =
        (load == null || load.isFinite() && load >= 0) &&
            (load == null || !unit.isNullOrBlank() && unit.length <= 32) &&
            (reps == null || reps.length <= 200) &&
            (rpe == null || rpe in 1.0..10.0)
}

@Serializable
data class StrengthSetDraft(
    val ordinal: Int,
    val load: String = "",
    val unit: String = "",
    val reps: String = "",
    val rpe: String = "",
) {
    internal fun actual(): StrengthSet? {
        val weight = load.decimalOrNull()
        val effort = rpe.decimalOrNull()
        if ((load.isNotBlank() && weight == null) || (rpe.isNotBlank() && effort == null)) return null
        return StrengthSet(weight, unit.trim().takeIf { weight != null }, reps.trim().ifBlank { null }, effort)
            .takeIf(StrengthSet::isValid)
    }
}

internal fun String.decimalOrNull() = trim().replace(',', '.').toDoubleOrNull()

internal fun PrescriptionComponent.nextSetDraft(result: ComponentProgress): StrengthSetDraft {
    val ordinal = result.sets.size
    result.draft?.takeIf { it.ordinal == ordinal }?.let { return it }
    val previous = result.sets.lastOrNull()
    val load = if (previous == null) targets?.load?.value else previous.load
    val unit = if (previous == null) targets?.load?.unit else previous.unit
    val intensity = targets?.intensity?.let { it.value ?: it.min?.takeIf { min -> min == it.max } }
    return StrengthSetDraft(
        ordinal, load?.targetNumber().orEmpty(), unit.orEmpty(),
        targets?.reps?.trim()?.takeIf { it.isNotEmpty() && it.all(Char::isDigit) }.orEmpty(),
        intensity?.targetNumber().orEmpty(),
    )
}

@Serializable
enum class ComponentStatus { Pending, Complete, Skipped }

@Serializable
data class ComponentProgress(
    val sets: List<StrengthSet> = emptyList(),
    val status: ComponentStatus = ComponentStatus.Pending,
    val draft: StrengthSetDraft? = null,
)

@Serializable
data class WorkoutProgress(
    val selected: Int? = null,
    val components: Map<Int, ComponentProgress> = emptyMap(),
    val restUntilMs: Long? = null,
    val notes: String = "",
    val reviewing: Boolean = false,
) {
    fun component(position: Int) = components[position] ?: ComponentProgress()
}

internal data class WorkoutReviewData(
    val sections: List<TimerSection>,
    val measurements: List<PendingMeasurement>,
    val now: ExecutionTime,
)

internal data class WorkoutReviewEdits(
    val components: Map<Int, ComponentProgress>,
    val notes: String,
    val measurements: Map<String, JsonElement>,
)

internal val PrescriptionComponent.isStrength get() = classification?.value == "strength" ||
    (classification == null && (targets?.sets != null || targets?.reps != null || targets?.load != null))
internal val PrescriptionComponent.isAerobic get() = classification?.value == "aerobic" || samplingProtocol != null
internal val PrescriptionComponent.isMobility get() = classification?.value == "mobility"
internal val PrescriptionComponent.explicitTimer get() = isAerobic || isMobility
internal val PrescriptionComponent.setTarget get() = targets?.sets?.takeIf { it > 0 }
internal val PrescriptionComponent.durationTargetMs get() =
    targets?.workSeconds?.takeIf { it > 0 }?.times(1000)?.toLong()
        ?: (durationMin ?: durationMax)?.takeIf { it > 0 }?.times(60_000)

internal fun TimerSection.componentPosition(components: List<PrescriptionComponent>): Int? {
    position?.let { return it.takeIf { it in components.indices } }
    val key = (target as? SectionTarget.Component)?.key ?: return null
    return components.indexOfFirst { it.key == key }.takeIf { it >= 0 }
}
