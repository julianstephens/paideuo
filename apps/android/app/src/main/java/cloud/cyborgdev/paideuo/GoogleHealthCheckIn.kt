package cloud.cyborgdev.paideuo

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import cloud.cyborgdev.paideuo.contracts.models.GoogleHealthRecoveryDay
import cloud.cyborgdev.paideuo.contracts.models.GoogleHealthRecoveryReading
import cloud.cyborgdev.paideuo.contracts.models.GoogleHealthRecoveryReading.Category
import cloud.cyborgdev.paideuo.contracts.models.GoogleHealthRecoveryReading.Coverage
import cloud.cyborgdev.paideuo.contracts.models.GoogleHealthWeightSource
import cloud.cyborgdev.paideuo.contracts.models.GoogleHealthWeightSourceSource
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

internal fun googleHealthSyncStatus(state: String): String = when (state) {
    "paused" -> "Off"
    "pending" -> "Waiting to sync"
    "success" -> "Synced"
    "partial" -> "Some readings were incomplete"
    "no_reading" -> "No reading"
    "permission_denied" -> "Permission required"
    "reconnect_required" -> "Reconnect Google Health"
    "request_failed" -> "Sync failed"
    "incomplete" -> "Sync incomplete"
    "rate_limited" -> "Waiting to retry"
    "confirming_create" -> "Confirming export with Google Health"
    "needs_review" -> "Google Health could not confirm the export"
    "provider_rejected" -> "Google Health rejected the weight"
    "invalid_weight" -> "Weight is outside the Google Health range"
    "remote_missing" -> "The exported weight was removed in Google Health"
    else -> "Unavailable"
}

private fun clockTime(iso: String?, offsetSeconds: Double?, timezone: String?): String? =
    iso?.let {
        runCatching {
            val instant = Instant.parse(it)
            val time = if (offsetSeconds == null) instant.atZone(timezone?.let(ZoneId::of) ?: ZoneOffset.UTC)
                else instant.plusMillis((offsetSeconds * 1000).toLong()).atZone(ZoneOffset.UTC)
            time.format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
        }.getOrNull()
    }

private fun sourceName(source: GoogleHealthWeightSourceSource): String? =
    listOf(source.device, source.app, source.platform).firstOrNull { !it.isNullOrBlank() }

internal fun GoogleHealthWeightSource.provenance(): String =
    listOfNotNull("Google Health", sourceName(source), clockTime(measuredAt, offsetSeconds, timezone))
        .joinToString(" · ")

internal fun GoogleHealthRecoveryReading.provenance(): String {
    val end = clockTime(measuredAt, offsetSeconds, timezone)
    val start = clockTime(startedAt, startOffsetSeconds, timezone)
    val time = if (start != null && end != null) "$start–$end" else end
    val coverageLabel = when (coverage) {
        Coverage.complete -> null
        Coverage.partial -> "Partial stage coverage"
        Coverage.interval_only -> "Stage data unavailable"
    }
    return listOfNotNull("Google Health", sourceName(source), time, coverageLabel).joinToString(" · ")
}

private fun rounded(value: Double) = NumberFormat.getNumberInstance().apply {
    maximumFractionDigits = 1
}.format(value)

private fun GoogleHealthRecoveryReading.summary(): String = when (category) {
    Category.sleep -> value?.let { "Sleep · ${rounded(it)} min asleep" }
        ?: intervalMinutes?.let { "Sleep · ${rounded(it)} min sleep interval" } ?: "Sleep"
    Category.restingHeartRate -> value?.let { "Resting heart rate · ${it.targetNumber()} BPM" } ?: "Resting heart rate"
    Category.hrv -> value?.let { "Heart rate variability · ${rounded(it)} ms RMSSD" } ?: "Heart rate variability"
    Category.weightImport -> value?.let { "Weight · ${it.targetNumber()} kg" } ?: "Weight"
}

@Composable
internal fun GoogleHealthCheckInReadings(day: GoogleHealthRecoveryDay, showWeight: Boolean) {
    val readings = day.readings + listOfNotNull(day.weight.takeIf { showWeight })
    val states = with(day.availability) {
        listOfNotNull(
            "Sleep" to sleep,
            "Resting heart rate" to restingHeartRate,
            "Heart rate variability" to hrv,
            ("Weight" to weightImport).takeIf { showWeight },
        ).filter { (_, state) -> state != "available" && state != "paused" }
    }
    if (readings.isEmpty() && states.isEmpty()) return
    PaideuoPanel {
        PaideuoStatus("Google Health")
        readings.forEach { reading ->
            Text(reading.summary(), style = MaterialTheme.typography.titleSmall)
            GoogleHealthCheckInDetail(reading.provenance())
            reading.stageMinutes?.takeIf { it.isNotEmpty() }?.let { stages ->
                GoogleHealthCheckInDetail(stages.entries.joinToString(" · ") { (name, minutes) ->
                    "${name.lowercase(Locale.ROOT)} ${rounded(minutes)} min"
                })
            }
        }
        states.forEach { (label, state) ->
            GoogleHealthCheckInDetail("$label · ${googleHealthSyncStatus(state)}")
        }
    }
}

@Composable
internal fun GoogleHealthCheckInDetail(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
