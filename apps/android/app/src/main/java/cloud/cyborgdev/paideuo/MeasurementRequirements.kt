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
    "sessionDuration" -> "Session duration"
    "sessionRpe" -> "Session RPE"
    else -> field
}
