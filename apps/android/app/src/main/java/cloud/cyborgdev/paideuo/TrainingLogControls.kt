package cloud.cyborgdev.paideuo

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp

@Composable
internal fun LogStatus(message: String, error: Boolean = false) {
    Text(
        message,
        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
        style = MaterialTheme.typography.bodyMedium,
    )
}

@Composable
internal fun LogChoices(
    label: String,
    value: String,
    choices: List<Pair<String, String>>,
    enabled: Boolean,
    allowClear: Boolean = true,
    onChange: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val selected = choices.firstOrNull { it.first == value }?.second ?: "Select"
    Box {
        WorkoutSecondaryButton("$label · $selected", enabled, icon = PaideuoIcon.Forward) {
            expanded = true
        }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            choices.forEach { (key, title) ->
                DropdownMenuItem(text = { Text(title) }, onClick = { expanded = false; onChange(key) })
            }
            if (allowClear && value.isNotEmpty()) {
                DropdownMenuItem(text = { Text("Clear $label") }, onClick = { expanded = false; onChange("") })
            }
        }
    }
}

@Composable
internal fun LogInput(
    label: String,
    value: String,
    onChange: (String) -> Unit,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    unit: String? = null,
    keyboard: KeyboardType = KeyboardType.Text,
    multiline: Boolean = false,
    signed: Boolean = false,
    error: String? = null,
    externalLabel: Boolean = false,
) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (externalLabel) {
            Text(
                label, color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelMedium,
            )
        }
        OutlinedTextField(
            value = value, onValueChange = onChange, label = if (externalLabel) null else { { Text(label) } },
            modifier = Modifier.fillMaxWidth().then(
                if (externalLabel) Modifier.semantics { contentDescription = label } else Modifier,
            ),
            enabled = enabled, singleLine = !multiline,
            maxLines = if (multiline) 5 else 1,
            keyboardOptions = KeyboardOptions(keyboardType = keyboard),
            suffix = unit?.let { { Text(it) } },
            leadingIcon = if (signed) {
                {
                    val negative = value.startsWith("-")
                    TextButton(
                        onClick = { onChange(if (negative) value.drop(1) else "-$value") },
                        enabled = enabled,
                        modifier = Modifier.semantics {
                            contentDescription = if (negative) "Make $label positive" else "Make $label negative"
                        },
                    ) { Text(if (negative) "+" else "−") }
                }
            } else null,
            isError = error != null,
            supportingText = error?.let { { Text(it) } },
        )
    }
}
