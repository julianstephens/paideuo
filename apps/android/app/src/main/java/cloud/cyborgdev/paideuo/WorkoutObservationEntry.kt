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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Serializable
internal data class ObservationDraft(
    val watts: String = "",
    val rpm: String = "",
    val resistance: String = "",
    val talk: String? = null,
)

/**
 * The same protocol-gated payload validation backs both save buttons. Invalid or missing
 * values never become zeros, and the cue's persisted timing and section stay unchanged.
 */
internal fun ObservationDraft.payload(prompt: MeasurementPrompt): JsonObject? {
    val power = watts.decimalOrNull()?.takeIf { it in 0.0..10_000.0 }
    val cadence = rpm.decimalOrNull()?.takeIf { it in 0.0..1_000.0 }
    val level = resistance.decimalOrNull()?.takeIf { it in 0.0..10_000.0 }
    if (prompt.cue.power && watts.isNotBlank() && power == null) return null
    if (prompt.cue.bikeFields && rpm.isNotBlank() && cadence == null) return null
    if (prompt.cue.bikeFields && resistance.isNotBlank() && level == null) return null
    if (talk != null && talk !in listOf("POS", "EQ", "NEG")) return null
    val wattValue = power.takeIf { prompt.cue.power }
    val cadenceValue = cadence.takeIf { prompt.cue.bikeFields }
    val resistanceValue = level.takeIf { prompt.cue.bikeFields }
    val talkValue = talk.takeIf { prompt.cue.talk }
    if (wattValue == null && cadenceValue == null && resistanceValue == null && talkValue == null) return null
    return buildJsonObject {
        put("componentKey", prompt.componentKey)
        put("sectionStartedAt", prompt.sectionStartMs)
        put("sectionId", prompt.sectionId)
        put("elapsedSeconds", prompt.elapsedSeconds)
        if (prompt.cueSeconds > 0) put("cueSeconds", prompt.cueSeconds)
        prompt.cue.bout?.let { put("bout", it) }
        prompt.cue.minute?.let { put("minute", it) }
        prompt.cue.phase?.let { put("phase", it) }
        wattValue?.let { put("watts", it) }
        talkValue?.let { put("talk", it) }
        cadenceValue?.let { put("rpm", it) }
        resistanceValue?.let { put("resistance", it) }
    }
}

/** Shared observation editor for the standard and focused timer layouts. */
@Composable
internal fun WorkoutObservationEntry(
    prompt: MeasurementPrompt,
    busy: Boolean,
    error: String?,
    draft: ObservationDraft,
    onDraft: (ObservationDraft) -> Unit,
    onSave: (JsonObject) -> Unit,
    showSaveButton: Boolean = true,
) {
        val watts = draft.watts
        val rpm = draft.rpm
        val resistance = draft.resistance
        val talk = draft.talk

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
                            onDraft(draft.copy(watts = ((power ?: 0.0) - 5).coerceAtLeast(0.0).targetNumber()))
                        }
                        OutlinedTextField(
                            watts, { onDraft(draft.copy(watts = it.take(12))) }, Modifier.weight(1f),
                            label = { Text("Watts") }, enabled = !busy,
                            isError = watts.isNotBlank() && power == null,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                        )
                        LargeIconButton(PaideuoIcon.Plus.drawable, "Increase watts", enabled = !busy) {
                            onDraft(draft.copy(watts = ((power ?: 0.0) + 5).coerceAtMost(10_000.0).targetNumber()))
                        }
                    }
                }
                if (bikeFields) {
                    OutlinedTextField(rpm, { onDraft(draft.copy(rpm = it.take(12))) }, label = { Text("Cadence (RPM)") },
                        enabled = !busy, singleLine = true, modifier = Modifier.fillMaxWidth(),
                        isError = rpm.isNotBlank() && cadence == null,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                    OutlinedTextField(resistance, { onDraft(draft.copy(resistance = it.take(12))) }, label = { Text("Resistance") },
                        enabled = !busy, singleLine = true, modifier = Modifier.fillMaxWidth(),
                        isError = resistance.isNotBlank() && bikeResistance == null,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                }
            }
            if (prompt.cue.talk) PaideuoPanel {
                Text("Talk test", style = MaterialTheme.typography.titleLarge)
                listOf("POS" to "Comfortable", "EQ" to "Borderline", "NEG" to "Difficult").forEach { (value, label) ->
                    PaideuoChoice(label, talk == value, !busy, Modifier.fillMaxWidth()) {
                        onDraft(draft.copy(talk = if (talk == value) null else value))
                    }
                }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (showSaveButton) {
                val payload = draft.payload(prompt)
                WorkoutPrimaryButton("Save observation", enabled = !busy && payload != null,
                    icon = PaideuoIcon.Check) {
                    payload?.let(onSave)
                }
            }
        }
}