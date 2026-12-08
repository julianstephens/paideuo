package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot
import java.util.Locale

internal fun String.titleLabel() = replace('_', ' ').replaceFirstChar { it.titlecase(Locale.getDefault()) }

internal fun workoutDuration(min: Long?, max: Long?) = when {
    min != null && max != null && min != max -> "$min–$max min"
    min != null -> "$min min"
    max != null -> "Up to $max min"
    else -> null
}

internal fun Double.targetNumber(): String = if (this == toLong().toDouble()) toLong().toString() else toString()

internal fun PrescriptionComponent.summary(compact: Boolean = false): String {
    val target = targets
    val setRep = listOfNotNull(target?.sets?.let { "$it sets" }, target?.reps?.let { "$it reps" })
        .joinToString(" × ").ifBlank { null }
    val compactSetRep = target?.sets?.let { sets -> target.reps?.let { reps -> "$sets × $reps" } }
    val intensity = target?.intensity?.let {
        it.value?.targetNumber() ?: listOfNotNull(it.min, it.max).distinct().joinToString("–") { n -> n.targetNumber() }
    }?.takeIf { it.isNotBlank() }?.let { "RPE $it" }
    val timed = target?.workSeconds?.takeIf { it > 0 }?.let { work ->
        val rest = target.restSeconds?.takeIf { it > 0 }
        listOfNotNull(
            target.repetitions?.let { "$it × ${work.targetNumber()} s" } ?: "${work.targetNumber()} s work",
            rest?.let { "${it.targetNumber()} s recovery" },
        ).joinToString(" / ")
    }
    if (compact) {
        val dose = compactSetRep ?: setRep ?: timed ?: workoutDuration(durationMin, durationMax)
        return listOfNotNull(dose, intensity, target?.grade?.let {
            listOfNotNull(it.min, it.max).distinct().joinToString("–").ifBlank { null }
        }).joinToString(" · ")
    }
    return listOfNotNull(
        setRep, target?.load?.let { "${it.value.targetNumber()} ${it.unit}" }, intensity,
        workoutDuration(durationMin, durationMax), timed,
        target?.restSeconds?.takeIf { it > 0 && timed == null }?.let { "${it.targetNumber()} s rest" },
        target?.grade?.let { listOfNotNull(it.min, it.max).distinct().joinToString("–").ifBlank { null } },
        target?.angleDegrees?.let { "${it.targetNumber()}°" },
    ).joinToString(" · ")
}

internal fun PrescriptionSnapshot.exceedsPlannedDuration(activeMs: Long): Boolean =
    (plannedDurationMax ?: plannedDurationMin)?.let { it > 0 && activeMs / 60_000.0 > it } == true
