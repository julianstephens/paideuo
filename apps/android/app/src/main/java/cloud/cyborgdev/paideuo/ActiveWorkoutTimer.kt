package cloud.cyborgdev.paideuo

internal data class ActiveWorkoutTimer(
    val execution: WorkoutExecution,
    val section: TimerSection?,
    val restUntilMs: Long?,
) {
    fun observationAt(deadline: Long, now: ExecutionTime): MeasurementPrompt? {
        val current = section ?: return null
        val components = execution.prescription.components
        val component = current.componentPosition(components)?.let(components::get) ?: return null
        val key = component.key?.takeIf(String::isNotBlank) ?: return null
        val sectionStart = execution.elapsedAt(now) - current.elapsedAt(execution, now)
        val relative = deadline - sectionStart
        if (relative < 0 || relative % 1000 != 0L) return null
        val cues = WorkoutCues(component)
        val cue = cues.due(relative / 1000)?.takeIf { it.seconds == relative / 1000 } ?: return null
        val seconds = cues.workSeconds(cue.seconds)
        return MeasurementPrompt(cues.eventId(current.id, key, cue), current.id, cue, key,
            component.name, current.startedAtMs, seconds, seconds)
    }

    fun cueTimes(now: ExecutionTime): List<Long> {
        val elapsed = execution.elapsedAt(now)
        val components = execution.prescription.components
        val component = section?.componentPosition(components)?.let(components::get)
        val intervalEnds = if (section != null && component != null) {
            val sectionStart = elapsed - section.elapsedAt(execution, now)
            val cues = WorkoutCues(component)
            ((if (component.explicitTimer) cues.phases.map { it.end } else emptyList()) + cues.measurementDeadlines()).map { sectionStart + it * 1000 }
        } else emptyList()
        return (intervalEnds + listOfNotNull(restUntilMs)).distinct().sorted()
    }
}
