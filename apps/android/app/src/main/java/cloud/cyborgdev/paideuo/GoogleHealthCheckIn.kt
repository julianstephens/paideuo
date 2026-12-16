package cloud.cyborgdev.paideuo

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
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

private fun duration(minutes: Double): String {
    val total = minutes.toInt().coerceAtLeast(0)
    return "${total / 60}h ${(total % 60).toString().padStart(2, '0')}m"
}

private fun stageMinutes(stages: Map<String, Double>, stage: String): Double =
    stages.entries.firstOrNull { it.key.equals(stage, ignoreCase = true) }?.value ?: 0.0

@Composable
private fun GoogleHealthMetric(label: String, value: String, modifier: Modifier = Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(value, style = MaterialTheme.typography.headlineMedium)
        Text(label.uppercase(Locale.ROOT), style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
internal fun GoogleHealthCheckInReadings(day: GoogleHealthRecoveryDay, showWeight: Boolean) {
    val sleep = day.readings.firstOrNull { it.category == Category.sleep }
    val resting = day.readings.firstOrNull { it.category == Category.restingHeartRate }
    val other = day.readings.filterNot {
        it.category == Category.sleep || it.category == Category.restingHeartRate
    } + listOfNotNull(day.weight.takeIf { showWeight })
    val states = with(day.availability) {
        listOfNotNull(
            ("Sleep" to this.sleep).takeIf { sleep == null && this.sleep != "paused" },
            ("Resting heart rate" to restingHeartRate).takeIf { resting == null && restingHeartRate != "paused" },
            ("Heart rate variability" to hrv).takeIf { hrv != "available" && hrv != "paused" },
            ("Weight" to weightImport).takeIf { showWeight && weightImport != "available" && weightImport != "paused" },
        )
    }
    if (day.readings.isEmpty() && other.isEmpty() && states.isEmpty()) return
    var expanded by remember(day) { mutableStateOf(false) }
    PaideuoPanel {
        PaideuoStatus("From Google Health")
        Text(
            listOfNotNull(
                sleep?.source?.let(::sourceName) ?: resting?.source?.let(::sourceName),
                "Device measurements",
            ).joinToString(" · "),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (sleep != null || resting != null) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(18.dp)) {
                GoogleHealthMetric(
                    "Asleep",
                    sleep?.value?.let(::duration) ?: sleep?.intervalMinutes?.let(::duration) ?: "—",
                    Modifier.weight(1f),
                )
                GoogleHealthMetric(
                    "Resting HR",
                    resting?.value?.let { "${it.targetNumber()} BPM" } ?: "—",
                    Modifier.weight(1f),
                )
            }
        }
        sleep?.stageMinutes?.takeIf { it.isNotEmpty() }?.let { stages ->
            val rem = stageMinutes(stages, "REM")
            val light = stageMinutes(stages, "light")
            val deep = stageMinutes(stages, "deep")
            val sum = rem + light + deep
            if (sum > 0) {
                Text("Sleep stages", style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(Modifier.fillMaxWidth().height(8.dp), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    listOf(rem to Color(0xFF35C5B7), light to Color(0xFF477F83), deep to Color(0xFF6389B8))
                        .filter { it.first > 0 }.forEach { (minutes, tint) ->
                            Box(Modifier.weight(minutes.toFloat()).height(8.dp)
                                .background(tint, RoundedCornerShape(3.dp)))
                        }
                }
                Text(
                    listOf("REM ${duration(rem)}", "Light ${duration(light)}", "Deep ${duration(deep)}")
                        .joinToString("   "),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        val missingWeight = showWeight && day.weight == null && day.availability.weightImport != "paused"
        if (missingWeight) {
            Text("Weight · ${googleHealthSyncStatus(day.availability.weightImport)}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(
            if (expanded) "Hide reading details  −" else "Reading details  +",
            Modifier.clickable { expanded = !expanded }
                .semantics { contentDescription = "Toggle Google Health reading details" },
            style = MaterialTheme.typography.labelLarge,
            color = PaideuoMint,
        )
        if (expanded) {
            (listOfNotNull(sleep, resting) + other).forEach { reading ->
                Text(reading.summary(), style = MaterialTheme.typography.titleSmall)
                GoogleHealthCheckInDetail(reading.provenance())
            }
            states.forEach { (label, state) ->
                if (label != "Weight" || !missingWeight) {
                    GoogleHealthCheckInDetail("$" + "{label} · $" + "{googleHealthSyncStatus(state)}")
                }
            }
        }
    }
}

@Composable
internal fun GoogleHealthCheckInDetail(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
