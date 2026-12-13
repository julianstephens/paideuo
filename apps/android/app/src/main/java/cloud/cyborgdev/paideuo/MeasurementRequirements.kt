package cloud.cyborgdev.paideuo

internal fun measurementRequirementLabel(field: String): String = when (field) {
    "duration" -> "Component duration"
    "sets" -> "Actual set count"
    "reps" -> "Actual repetitions"
    "load" -> "Actual load"
    "rpe" -> "Component RPE"
    "aerobicWatts" -> "Cycling power"
    "aerobicTalk" -> "Talk-test observation"
    "aerobicPowerCues" -> "All prescribed work-minute power cues"
    else -> field
}

internal fun sessionMeasurementLabel(field: String): String = if (field == "duration") "Actual duration" else "Session RPE"
