package cloud.cyborgdev.paideuo

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.unit.dp

/**
 * Benchmark setup and result use the backend's existing aerobicMeasurements.benchmark fields.
 * This is persisted in the local execution, not in a separate mutable timer.
 */
@Composable
internal fun WorkoutBenchmarkEditor(
    saved: BenchmarkResult?,
    elapsedMs: Long?,
    busy: Boolean,
    onSave: (BenchmarkResult) -> Unit,
    onCancel: () -> Unit,
) {
    var bike by rememberSaveable { mutableStateOf(saved?.bike.orEmpty()) }
    var resistance by rememberSaveable { mutableStateOf(saved?.resistance?.targetNumber().orEmpty()) }
    var targetRpm by rememberSaveable { mutableStateOf(saved?.targetRpm?.targetNumber().orEmpty()) }
    var watts by rememberSaveable { mutableStateOf(saved?.consoleWatts?.targetNumber().orEmpty()) }
    var cadence by rememberSaveable { mutableStateOf(saved?.consoleRpm?.targetNumber().orEmpty()) }
    var seconds by rememberSaveable { mutableStateOf(saved?.durationSeconds?.toString().orEmpty()) }
    var rpe by rememberSaveable { mutableStateOf(saved?.effort?.targetNumber().orEmpty()) }
    val result = if (bike.isNotBlank() && resistance.decimalOrNull() != null &&
        targetRpm.decimalOrNull() != null &&
        (watts.isBlank() || watts.decimalOrNull() != null) &&
        (cadence.isBlank() || cadence.decimalOrNull() != null) &&
        (seconds.isBlank() || seconds.toLongOrNull() != null) &&
        (rpe.isBlank() || rpe.decimalOrNull() != null)
    ) {
        BenchmarkResult(
            bike.trim(), checkNotNull(resistance.decimalOrNull()), checkNotNull(targetRpm.decimalOrNull()),
            watts.decimalOrNull(), cadence.decimalOrNull(), seconds.toLongOrNull(), rpe.decimalOrNull(),
        ).takeIf(BenchmarkResult::isValid)
    } else null

    PaideuoPanel(bordered = false) {
        Text("Cycling benchmark", style = MaterialTheme.typography.titleLarge)
        Text("Use the same bike, resistance and target cadence across repeat tests. Record only measured values.",
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(bike, { bike = it.take(200) }, Modifier.fillMaxWidth(),
                label = { Text("Bike / station") }, enabled = !busy, singleLine = true)
            OutlinedTextField(resistance, { resistance = it.take(12) }, Modifier.fillMaxWidth(),
                label = { Text("Resistance") }, enabled = !busy, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            OutlinedTextField(targetRpm, { targetRpm = it.take(12) }, Modifier.fillMaxWidth(),
                label = { Text("Target cadence (RPM)") }, enabled = !busy, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            OutlinedTextField(watts, { watts = it.take(12) }, Modifier.fillMaxWidth(),
                label = { Text("Console power (W) · optional") }, enabled = !busy, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            OutlinedTextField(cadence, { cadence = it.take(12) }, Modifier.fillMaxWidth(),
                label = { Text("Console cadence (RPM) · optional") }, enabled = !busy, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            OutlinedTextField(seconds, { seconds = it.take(10) }, Modifier.fillMaxWidth(),
                label = { Text("Benchmark duration (seconds) · optional") }, enabled = !busy, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
            elapsedMs?.takeIf { it >= 1000 }?.let {
                WorkoutSecondaryButton("Use timer duration · ${formatSeconds(it / 1000)}",
                    enabled = !busy && it / 1000 <= 21_600) { seconds = (it / 1000).toString() }
            }
            OutlinedTextField(rpe, { rpe = it.take(12) }, Modifier.fillMaxWidth(),
                label = { Text("Benchmark RPE (1–10) · optional") }, enabled = !busy, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
        }
        if (result == null) {
            Text("Enter a bike, resistance and target cadence. Numeric fields must be within protocol limits.",
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        WorkoutPrimaryButton("Save benchmark result", enabled = !busy && result != null) {
            result?.let(onSave)
        }
        WorkoutSecondaryButton("Cancel", enabled = !busy, onClick = onCancel)
    }
}
