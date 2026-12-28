package cloud.cyborgdev.paideuo

internal enum class TrainingPeriod(val badge: String, val label: String) {
    Morning("AM", "Morning"), Midday("", "Midday"), Evening("PM", "Evening"), Flexible("", "Flexible");

    companion object {
        private val prefix = Regex("^\\s*(am|midday|pm)\\s*(?:·|:|[-–—])\\s*\\S", RegexOption.IGNORE_CASE)
        fun from(value: String?, title: String? = null): TrainingPeriod {
            val period = value?.takeIf { it in setOf("am", "midday", "pm") } ?: title?.takeUnless { it.contains(" / ") }
                ?.let { prefix.find(it)?.groupValues?.get(1)?.lowercase() }
            return when (period) {
                "am" -> Morning
                "midday" -> Midday
                "pm" -> Evening
                else -> Flexible
            }
        }

        fun rank(rest: Boolean, value: String?, title: String?): Int =
            if (rest) entries.size else from(value, title).ordinal
    }
}

internal val ScheduleEntry.periodRank: Int
    get() = TrainingPeriod.rank(status == "Rest" || type == "rest", trainingPeriod, title)

internal val scheduleEntryOrder = compareBy<ScheduleEntry> { it.date }.thenBy { it.periodRank }
