package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
data class StrengthSet(val load: Double?, val unit: String?, val reps: String?, val rpe: Double?, val notes: String = "") {
    internal fun isValid() =
        (load == null || load.isFinite() && load >= 0) &&
            (load == null || !unit.isNullOrBlank() && unit.length <= 32) &&
            (reps == null || reps.length <= 200) &&
            (rpe == null || rpe in 1.0..10.0) && notes.length <= 10_000
}

@Serializable
data class StrengthSetDraft(
    val ordinal: Int,
    val load: String = "",
    val unit: String = "",
    val reps: String = "",
    val rpe: String = "",
    val notes: String = "",
) {
    internal fun actual(): StrengthSet? {
        val weight = load.decimalOrNull()
        val effort = rpe.decimalOrNull()
        if ((load.isNotBlank() && weight == null) || (rpe.isNotBlank() && effort == null)) return null
        if (weight != null && unit !in setOf("lb", "kg")) return null
        return StrengthSet(weight, unit.trim().takeIf { weight != null }, reps.trim().ifBlank { null }, effort, notes.trim())
            .takeIf(StrengthSet::isValid)
    }
}

internal fun String.decimalOrNull() = trim().replace(',', '.').toDoubleOrNull()

internal fun PrescriptionComponent.nextSetDraft(result: ComponentProgress, ordinal: Int = result.draft?.ordinal ?: result.nextOrdinal): StrengthSetDraft {
    result.draft?.takeIf { it.ordinal == ordinal }?.let { return it }
    val previous = result.setsByOrdinal.entries.lastOrNull { it.key < ordinal }?.value
    val load = if (previous == null && result.sets.isEmpty()) targets?.load?.value else previous?.load
    val unit = previous?.unit ?: targets?.load?.unit
    val intensity = targets?.intensity?.let { it.value ?: it.min?.takeIf { min -> min == it.max } }
    return StrengthSetDraft(
        ordinal, load?.targetNumber().orEmpty(), unit.orEmpty(),
        targets?.reps?.trim()?.takeIf { it.isNotEmpty() && it.all(Char::isDigit) }.orEmpty(),
        intensity?.targetNumber().orEmpty(), notes = "",
    )
}

@Serializable
enum class ComponentStatus { Pending, Complete, Skipped }

@Serializable
data class BenchmarkResult(
    val bike: String,
    val resistance: Double,
    val targetRpm: Double,
    val consoleWatts: Double? = null,
    val consoleRpm: Double? = null,
    val durationSeconds: Long? = null,
    val effort: Double? = null,
) {
    fun isValid() = bike.isNotBlank() && bike.length <= 200 &&
        resistance.isFinite() && resistance in 0.0..10_000.0 &&
        targetRpm.isFinite() && targetRpm in 1.0..1_000.0 &&
        (consoleWatts == null || consoleWatts.isFinite() && consoleWatts in 0.0..10_000.0) &&
        (consoleRpm == null || consoleRpm.isFinite() && consoleRpm in 0.0..1_000.0) &&
        (durationSeconds == null || durationSeconds in 1..21_600) &&
        (effort == null || effort.isFinite() && effort in 1.0..10.0)
}

@Serializable
data class ComponentProgress(
    val sets: List<StrengthSet> = emptyList(),
    val status: ComponentStatus = ComponentStatus.Pending,
    val draft: StrengthSetDraft? = null,
    val setRecords: List<SetRecord> = emptyList(),
    val autoCompleted: Boolean = false,
    val durationMin: Long? = null,
    val rounds: Long? = null,
    val notes: String = "",
    val rpe: Double? = null,
    val benchmark: BenchmarkResult? = null,
) {
    fun validActuals() = (durationMin == null || durationMin in 0..MAX_WHOLE_ACTUAL) &&
        (rounds == null || rounds in 0..MAX_WHOLE_ACTUAL) && notes.length <= 10_000 &&
        (rpe == null || rpe in 1.0..10.0) &&
        (benchmark == null || benchmark.isValid())

    val records get() = setRecords.ifEmpty { sets.indices.map { SetRecord(it, "legacy:$it") } }
    val setsByOrdinal get() = records.map { it.ordinal }.zip(sets).toMap()
    val nextOrdinal get() = (0..sets.size).first { it !in setsByOrdinal }

    fun withSets(entries: List<Pair<SetRecord, StrengthSet>>): ComponentProgress {
        val sorted = entries.sortedBy { it.first.ordinal }
        return copy(setRecords = sorted.map { it.first }, sets = sorted.map { it.second })
    }
}

@Serializable
data class SetRecord(val ordinal: Int, val id: String, val capturedAtMs: Long? = null)


@Serializable
data class WorkoutProgress(
    val selected: Int? = null,
    val components: Map<Int, ComponentProgress> = emptyMap(),
    val restUntilMs: Long? = null,
    val notes: String = "",
    val sessionRpe: Double? = null,
    val reviewing: Boolean = false,
    val autoPausedAtMs: Long? = null,
    val timezone: String? = null,
    val syncPayload: JsonElement? = null,
    val editsAfterSyncAttempt: Boolean = false,
    val conflictRevision: String? = null,
    val remoteCompleted: Boolean = false,
    val strengthSetsSynced: Boolean = false,
    val completedDate: String? = null,
    val unavailableMeasurements: List<UnavailableOutcome>? = null,
    val v2Runtime: V2RuntimeBinding? = null,
    val v2ReceiptId: String? = null,
    val v2AcknowledgedAtMs: Long? = null,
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
    val deletedMeasurements: Set<String> = emptySet(),
    val sessionRpe: Double? = null,
    val unavailableMeasurements: List<UnavailableOutcome>? = null,
)

internal val PrescriptionComponent.isStrength get() = classification?.value == "strength" ||
    (classification == null && (targets?.sets != null || targets?.reps != null || targets?.load != null))
internal val PrescriptionComponent.isAerobic get() = classification?.value == "aerobic" || samplingProtocol != null
internal val PrescriptionComponent.isMobility get() = classification?.value == "mobility"
internal val PrescriptionComponent.explicitTimer get() = !isStrength
internal val PrescriptionComponent.setTarget get() = targets?.sets?.takeIf { it > 0 }
internal val PrescriptionComponent.durationTargetMs get() =
    targets?.workSeconds?.takeIf { it > 0 }?.times(1000)?.toLong()
        ?: (durationMin ?: durationMax)?.takeIf { it > 0 }?.times(60_000)

internal fun TimerSection.componentPosition(components: List<PrescriptionComponent>): Int? {
    position?.let { return it.takeIf { it in components.indices } }
    val key = (target as? SectionTarget.Component)?.key ?: return null
    return components.indexOfFirst { it.key == key }.takeIf { it >= 0 }
}

internal const val MAX_WHOLE_ACTUAL = 9_007_199_254_740_991L

