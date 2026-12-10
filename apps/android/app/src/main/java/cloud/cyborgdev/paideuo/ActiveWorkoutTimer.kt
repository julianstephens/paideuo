package cloud.cyborgdev.paideuo

internal data class ActiveWorkoutTimer(
    val execution: WorkoutExecution,
    val section: TimerSection?,
    val restUntilMs: Long?,
) {
    fun cueTimes(now: ExecutionTime): List<Long> {
        val elapsed = execution.elapsedAt(now)
        val components = execution.prescription.components
        val component = section?.componentPosition(components)?.let(components::get)
        val intervalEnds = if (section != null && component?.explicitTimer == true) {
            val sectionStart = elapsed - section.elapsedAt(execution, now)
            val cues = WorkoutCues(component)
            (cues.phases.map { it.end } + cues.measurementDeadlines()).map { sectionStart + it * 1000 }
        } else emptyList()
        return (intervalEnds + listOfNotNull(restUntilMs)).distinct().sorted()
    }
}
