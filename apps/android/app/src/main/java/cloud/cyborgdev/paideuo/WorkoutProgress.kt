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
enum class ComponentStatus { Pending, Complete, Skipped }

@Serializable
data class ComponentProgress(
    val sets: List<StrengthSet> = emptyList(),
    val status: ComponentStatus = ComponentStatus.Pending,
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
