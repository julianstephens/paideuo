package cloud.cyborgdev.paideuo

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import cloud.cyborgdev.paideuo.contracts.models.MeasurementAttempt
import cloud.cyborgdev.paideuo.contracts.models.MeasurementDefinition
import cloud.cyborgdev.paideuo.contracts.models.MeasurementField
import cloud.cyborgdev.paideuo.contracts.models.MeasurementWrite
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive
import retrofit2.HttpException

@Serializable
private data class PendingPerformance(val definition: MeasurementDefinition, val write: MeasurementWrite)

private const val SAFE_INTEGER = 9_007_199_254_740_991L

internal data class PerformanceValues(val values: JsonObject, val invalid: Set<String>)

internal fun performanceValues(definition: MeasurementDefinition, drafts: JsonObject): PerformanceValues {
    val invalid = mutableSetOf<String>()
    val values = buildMap {
        for (field in definition.fields) {
            val raw = drafts[field.key]?.jsonPrimitive?.content.orEmpty().trim()
            if (raw.isEmpty() && !field.required) continue
            val parsed = field.parse(raw)
            if (parsed == null) invalid += field.key else put(field.key, parsed)
        }
    }
    return PerformanceValues(JsonObject(values), invalid)
}

private fun MeasurementField.parse(text: String): JsonPrimitive? {
    if (type == MeasurementField.Type.choice) {
        return choices.orEmpty().firstOrNull { it.value == text }?.value?.let(::JsonPrimitive)
    }
    val value = text.decimalOrNull()?.takeIf {
        it.isFinite() && (minimum == null || it >= minimum) &&
            (maximum == null || it <= maximum) && (exclusiveMinimum == null || it > exclusiveMinimum)
    } ?: return null
    return if (type == MeasurementField.Type.integer) {
        text.toLongOrNull()?.takeIf { it in -SAFE_INTEGER..SAFE_INTEGER }?.let(::JsonPrimitive)
    } else JsonPrimitive(value)
}

private fun MeasurementDefinition.setupLabel() = setup.joinToString(" · ") { it.value }

@Composable
internal fun PerformanceScreen(log: TrainingLog, ownerId: String, date: LocalDate, onBack: () -> Unit) {
    key(ownerId, date) { PerformanceScreenContent(log, ownerId, date, onBack) }
}

@Composable
private fun PerformanceScreenContent(log: TrainingLog, ownerId: String, date: LocalDate, onBack: () -> Unit) {
    var catalog by remember { mutableStateOf<List<MeasurementDefinition>?>(null) }
    var catalogError by remember { mutableStateOf(false) }
    var retryCatalog by remember { mutableIntStateOf(0) }
    var selectedKey by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingJson by rememberSaveable { mutableStateOf<String?>(null) }
    var confirmation by rememberSaveable { mutableStateOf(false) }
    var historyOpen by rememberSaveable { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var refreshPrevious by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    val drafts = rememberSaveableStateHolder()

    LaunchedEffect(log, ownerId, retryCatalog) {
        catalogError = false
        try {
            catalog = log.definitions(ownerId)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            catalogError = true
        }
    }

    val pending = remember(pendingJson) { pendingJson?.let { apiJson.decodeFromString<PendingPerformance>(it) } }
    val definition = pending?.definition ?: catalog?.let { list ->
        list.firstOrNull { it.key == selectedKey } ?: list.singleOrNull()
    }
    BackHandler(enabled = busy || historyOpen) {
        if (!busy) historyOpen = false
    }
    if (historyOpen && definition != null) {
        PerformanceHistoryScreen(log, ownerId, definition) { historyOpen = false }
        return
    }

    if (definition != null) {
        drafts.SaveableStateProvider("${definition.key}:${definition.version}") {
            PerformanceEditor(
                log, ownerId, date, definition, catalog.orEmpty(), busy, pending != null, saveError,
                confirmation, refreshPrevious, onBack,
                onSelect = {
                    selectedKey = it
                    confirmation = false
                    saveError = null
                },
                onHistory = { historyOpen = true },
                onEdit = { confirmation = false; saveError = null },
            ) { values, notes, onSaved ->
                if (!busy) {
                    val write = pending?.write ?: MeasurementWrite(
                        definition.key, definition.version, date.toString(),
                        UUID.randomUUID().toString(), values, notes.trim(),
                    )
                    pendingJson = apiJson.encodeToString(PendingPerformance(definition, write))
                    busy = true
                    confirmation = false
                    saveError = null
                    scope.launch {
                        try {
                            log.record(ownerId, write)
                            onSaved()
                            confirmation = true
                            pendingJson = null
                            refreshPrevious++
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (http: HttpException) {
                            if (http.code() in 400..499 && http.code() !in setOf(408, 429)) {
                                pendingJson = null
                                saveError = http.paideuoMessage() ?: "Paideuo could not save this measurement."
                            } else {
                                saveError = "Could not confirm the save. Retry when connected."
                            }
                        } catch (_: Exception) {
                            saveError = "Could not confirm the save. Retry when connected."
                        } finally {
                            busy = false
                        }
                    }
                }
            }
        }
        return
    }

    PaideuoScreen(header = { PaideuoHeader("Today", onBack) }) {
        PerformanceTitle(date)
        when {
            catalogError -> {
                LogStatus("Could not load measurement definitions.", error = true)
                WorkoutSecondaryButton("Retry") { retryCatalog++ }
            }
            catalog == null -> CircularProgressIndicator()
            catalog.orEmpty().isEmpty() -> Text("No measurement definitions are available.")
            else -> {
                Text("Choose a measurement", style = MaterialTheme.typography.titleMedium)
                catalog.orEmpty().forEach { protocol ->
                    ProtocolCard(protocol) { selectedKey = protocol.key }
                }
            }
        }
    }
}

@Composable
private fun PerformanceTitle(date: LocalDate) =
    WorkoutScreenTitle(
        "Record measurement", "Performance log", date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)),
    )

@Composable
private fun ProtocolCard(definition: MeasurementDefinition, onClick: (() -> Unit)? = null) {
    PaideuoPanel(
        highlighted = true,
        decoration = if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier,
    ) {
        PaideuoStatus("Measurement")
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(definition.title, Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall)
            if (onClick != null) PaideuoGlyph(PaideuoIcon.Forward)
        }
        definition.setupLabel().takeIf(String::isNotEmpty)?.let {
            Text(it, color = MaterialTheme.colorScheme.onPrimaryContainer)
        }
    }
}

@Composable
private fun PerformanceEditor(
    log: TrainingLog,
    ownerId: String,
    date: LocalDate,
    definition: MeasurementDefinition,
    catalog: List<MeasurementDefinition>,
    busy: Boolean,
    pending: Boolean,
    saveError: String?,
    confirmation: Boolean,
    refreshPrevious: Int,
    onBack: () -> Unit,
    onSelect: (String) -> Unit,
    onHistory: () -> Unit,
    onEdit: () -> Unit,
    onSubmit: (JsonObject, String, () -> Unit) -> Unit,
) {
    var draftJson by rememberSaveable { mutableStateOf("{}") }
    var notes by rememberSaveable { mutableStateOf("") }
    var validationRequested by rememberSaveable { mutableStateOf(false) }
    var choosing by remember { mutableStateOf(false) }
    var previous by remember(log, ownerId, definition.key, definition.version, date) {
        mutableStateOf<Result<MeasurementAttempt?>?>(null)
    }
    var retryPrevious by remember { mutableIntStateOf(0) }
    val draft = remember(draftJson) { apiJson.decodeFromString<JsonObject>(draftJson) }
    val fields = remember(definition, draft) { performanceValues(definition, draft) }

    LaunchedEffect(log, ownerId, definition.key, definition.version, date, refreshPrevious, retryPrevious) {
        previous = null
        previous = try {
            Result.success(log.previous(ownerId, definition, date))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Result.failure(error)
        }
    }

    val editable = !busy && !pending
    PaideuoScreen(
        header = { PaideuoHeader("Today", onBack, enabled = !busy) },
        footer = {
            if (confirmation) LogStatus("Measurement saved.")
            if (saveError != null) LogStatus(saveError, error = true)
            else if (pending && !busy) LogStatus("The save is awaiting confirmation. Retry when connected.")
            WorkoutPrimaryButton(
                when {
                    busy -> "Saving…"
                    pending -> "Retry save"
                    confirmation -> "Record another"
                    else -> "Save measurement"
                },
                enabled = !busy,
                icon = if (confirmation) PaideuoIcon.Plus else PaideuoIcon.Check,
            ) {
                if (confirmation) {
                    onEdit()
                } else if (pending || fields.invalid.isEmpty()) {
                    onSubmit(fields.values, notes) {
                        draftJson = "{}"
                        notes = ""
                        validationRequested = false
                    }
                } else {
                    validationRequested = true
                }
            }
        },
    ) {
        PerformanceTitle(date)
        Box {
            ProtocolCard(definition, if (catalog.size > 1 && editable) ({ choosing = true }) else null)
            DropdownMenu(choosing, onDismissRequest = { choosing = false }) {
                catalog.forEach { protocol ->
                    DropdownMenuItem(
                        text = { Text(listOf(protocol.title, protocol.setupLabel()).filter(String::isNotEmpty).joinToString(" · ")) },
                        onClick = { choosing = false; onSelect(protocol.key) },
                    )
                }
            }
        }
        Text("Your result", style = MaterialTheme.typography.titleLarge)
        val input: @Composable (MeasurementField, Modifier) -> Unit = { field, modifier ->
            val value = draft[field.key]?.jsonPrimitive?.content.orEmpty()
            val change: (String) -> Unit = { next ->
                draftJson = JsonObject(draft + (field.key to JsonPrimitive(next))).toString()
                onEdit()
            }
            val invalid = validationRequested && field.key in fields.invalid
            val label = if (field.required) field.label else "${field.label} · optional"
            if (field.type == MeasurementField.Type.choice) {
                LogChoices(label, value, field.choices.orEmpty().map { it.value to it.label }, editable, onChange = change)
                if (invalid) LogStatus("Choose ${field.label.lowercase()}.", error = true)
            } else {
                LogInput(
                    label, value, { change(it.take(64)) }, editable, modifier, field.unit,
                    keyboard = if (field.type == MeasurementField.Type.integer) KeyboardType.Number else KeyboardType.Decimal,
                    signed = (field.minimum == null || field.minimum < 0) &&
                        (field.exclusiveMinimum == null || field.exclusiveMinimum < 0),
                    error = if (invalid) field.validationHint() else null,
                    externalLabel = true,
                )
            }
        }
        val firstPair = definition.fields.take(2)
        val pairNumbers = firstPair.size == 2 && firstPair.none { it.type == MeasurementField.Type.choice }
        if (pairNumbers) {
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                if (maxWidth >= 300.dp && LocalDensity.current.fontScale <= 1.25f) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        firstPair.forEach { input(it, Modifier.weight(1f)) }
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        firstPair.forEach { input(it, Modifier) }
                    }
                }
            }
        }
        definition.fields.drop(if (pairNumbers) 2 else 0).forEach { input(it, Modifier) }
        LogInput("Notes · optional", notes, { notes = it.take(10_000); onEdit() }, editable, multiline = true)

        PaideuoPanel {
            PaideuoStatus("Last entry", PaideuoIcon.Clock)
            val result = previous
            when {
                result == null -> CircularProgressIndicator(Modifier.size(24.dp))
                result.isFailure -> {
                    LogStatus("Could not load the last entry.", error = true)
                    TextButton(onClick = { retryPrevious++ }) { Text("Retry last entry") }
                }
                result.getOrNull() == null -> Text("No earlier attempts for this protocol version.")
                else -> AttemptDetails(checkNotNull(result.getOrNull()), showProtocol = false)
            }
            TextButton(onClick = onHistory, enabled = !busy) { Text("View history") }
        }
    }
}

private fun MeasurementField.validationHint(): String {
    val limits = listOfNotNull(
        minimum?.let { "At least ${it.targetNumber()}" },
        exclusiveMinimum?.let { "Greater than ${it.targetNumber()}" },
        maximum?.let { "At most ${it.targetNumber()}" },
    )
    return limits.takeIf(List<String>::isNotEmpty)?.joinToString(" · ")
        ?: if (type == MeasurementField.Type.integer) "Enter a whole number." else "Enter a number."
}

@Composable
private fun AttemptDetails(attempt: MeasurementAttempt, showProtocol: Boolean) {
    Text(LocalDate.parse(attempt.date).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)),
        style = MaterialTheme.typography.labelMedium)
    if (showProtocol) {
        Text("Version ${attempt.definition.version}", style = MaterialTheme.typography.labelMedium)
        attempt.definition.setupLabel().takeIf(String::isNotEmpty)?.let { Text(it) }
    }
    attempt.definition.fields.forEach { field ->
        val raw = attempt.propertyValues[field.key]?.jsonPrimitive ?: return@forEach
        val value = if (field.type == MeasurementField.Type.choice) {
            field.choices.orEmpty().firstOrNull { it.value == raw.contentOrNull }?.label ?: raw.content
        } else {
            raw.doubleOrNull?.targetNumber() ?: raw.content
        }
        val result = listOfNotNull(value, field.unit).joinToString(" ")
        Text("${field.label} · $result", style = MaterialTheme.typography.bodyMedium)
    }
    if (attempt.notes.isNotBlank()) Text(attempt.notes)
}

@Composable
private fun PerformanceHistoryScreen(
    log: TrainingLog,
    ownerId: String,
    definition: MeasurementDefinition,
    onBack: () -> Unit,
) {
    var entries by remember { mutableStateOf<List<MeasurementAttempt>?>(null) }
    var cursor by remember { mutableStateOf<String?>(null) }
    var request by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf(false) }
    LaunchedEffect(request) {
        loading = true
        error = false
        try {
            val page = log.history(ownerId, definition.key, cursor)
            entries = entries.orEmpty() + page.items
            cursor = page.nextCursor
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = true
        } finally {
            loading = false
        }
    }
    PaideuoScreen(header = { PaideuoHeader("Measurement", onBack) }) {
        WorkoutScreenTitle("Measurement history", "Performance log", definition.title)
        entries?.forEach { attempt ->
            PaideuoPanel { AttemptDetails(attempt, showProtocol = true) }
        }
        if (entries?.isEmpty() == true) Text("No attempts recorded.")
        if (loading) CircularProgressIndicator()
        else if (error) {
            LogStatus("Could not load measurement history.", error = true)
            WorkoutSecondaryButton("Retry") { request++ }
        } else if (cursor != null) {
            WorkoutSecondaryButton("Load more") { request++ }
        }
    }
}
