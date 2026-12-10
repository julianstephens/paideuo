package cloud.cyborgdev.paideuo

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Shared observation editor for the standard and focused timer layouts. */
@Composable
internal fun WorkoutObservationEntry(
    prompt: MeasurementPrompt,
    busy: Boolean,
    error: String?,
    onSave: (JsonObject) -> Unit,
) {
    // Key the entire form, not just individual values: moving between cues must never carry inputs.
    key(prompt.eventId) {
        var watts by rememberSaveable { mutableStateOf("") }
        var rpm by rememberSaveable { mutableStateOf("") }
        var resistance by rememberSaveable { mutableStateOf("") }
        var talk by rememberSaveable { mutableStateOf<String?>(null) }

        val power = watts.decimalOrNull()?.takeIf { it in 0.0..10_000.0 }
        val cadence = rpm.decimalOrNull()?.takeIf { it in 0.0..1_000.0 }
        val bikeResistance = resistance.decimalOrNull()?.takeIf { it in 0.0..10_000.0 }
        val invalid = (watts.isNotBlank() && power == null) ||
            (rpm.isNotBlank() && cadence == null) ||
            (resistance.isNotBlank() && bikeResistance == null)
        val bikeFields = prompt.cue.bikeFields
        val available = power != null || cadence != null || bikeResistance != null || talk != null

        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (prompt.cue.power || bikeFields) PaideuoPanel {
                Text("Workload", style = MaterialTheme.typography.titleLarge)
                Text("Record only the values you can measure. Blank values stay missing.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (prompt.cue.power) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        LargeIconButton(PaideuoIcon.Minus.drawable, "Decrease watts", enabled = !busy) {
                            watts = ((power ?: 0.0) - 5).coerceAtLeast(0.0).targetNumber()
                        }
                        OutlinedTextField(
                            watts, { watts = it.take(12) }, Modifier.weight(1f),
                            label = { Text("Watts") }, enabled = !busy,
                            isError = watts.isNotBlank() && power == null,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                        )
                        LargeIconButton(PaideuoIcon.Plus.drawable, "Increase watts", enabled = !busy) {
                            watts = ((power ?: 0.0) + 5).coerceAtMost(10_000.0).targetNumber()
                        }
                    }
                }
                if (bikeFields) {
                    OutlinedTextField(rpm, { rpm = it.take(12) }, label = { Text("Cadence (RPM)") },
                        enabled = !busy, singleLine = true, modifier = Modifier.fillMaxWidth(),
                        isError = rpm.isNotBlank() && cadence == null,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                    OutlinedTextField(resistance, { resistance = it.take(12) }, label = { Text("Resistance") },
                        enabled = !busy, singleLine = true, modifier = Modifier.fillMaxWidth(),
                        isError = resistance.isNotBlank() && bikeResistance == null,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                }
            }
            if (prompt.cue.talk) PaideuoPanel {
                Text("Talk test", style = MaterialTheme.typography.titleLarge)
                listOf("POS" to "Comfortable", "EQ" to "Borderline", "NEG" to "Difficult").forEach { (value, label) ->
                    PaideuoChoice(label, talk == value, !busy, Modifier.fillMaxWidth()) {
                        talk = if (talk == value) null else value
                    }
                }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            WorkoutPrimaryButton("Save observation", enabled = !busy && !invalid && available, icon = PaideuoIcon.Check) {
                onSave(buildJsonObject {
                    put("componentKey", prompt.componentKey)
                    put("sectionStartedAt", prompt.sectionStartMs)
                    put("sectionId", prompt.sectionId)
                    put("elapsedSeconds", prompt.elapsedSeconds)
                    if (prompt.cueSeconds > 0) put("cueSeconds", prompt.cueSeconds)
                    prompt.cue.bout?.let { put("bout", it) }
                    prompt.cue.minute?.let { put("minute", it) }
                    prompt.cue.phase?.let { put("phase", it) }
                    power?.let { put("watts", it) }
                    talk?.let { put("talk", it) }
                    cadence?.let { put("rpm", it) }
                    bikeResistance?.let { put("resistance", it) }
                })
            }
        }
    }
}
