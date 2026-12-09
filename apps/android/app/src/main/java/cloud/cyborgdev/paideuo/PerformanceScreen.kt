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
import java.time.LocalDate
import java.time.Instant
import java.time.ZoneId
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
private data class PendingPerformance(val definition: PerformanceDefinition, val write: PerformanceWrite)

internal data class PerformanceValues(val values: JsonObject, val invalid: Set<String>)

internal fun performanceValues(definition: PerformanceDefinition, drafts: JsonObject): PerformanceValues {
    val invalid = mutableSetOf<String>()
    val values = buildMap {
        for (field in definition.fields) {
            val raw = drafts[field.key]?.jsonPrimitive?.content.orEmpty().trim()
            if (raw.isEmpty() && !field.required) continue
            val parsed = when (field.type) {
                "enum" -> raw.takeIf { it in field.choices.orEmpty() }?.let(::JsonPrimitive)
                "text" -> raw.takeIf { it.length <= 500 }?.let(::JsonPrimitive)
                "duration" -> raw.toLongOrNull()?.takeIf {
                    it > 0 && (field.min == null || it.toDouble() >= field.min) &&
                        (field.max == null || it.toDouble() <= field.max)
                }?.let(::JsonPrimitive)
                "number" -> raw.decimalOrNull()?.takeIf {
                    it.isFinite() && (field.min == null || it >= field.min) &&
                        (field.max == null || it <= field.max)
                }?.let(::JsonPrimitive)
                else -> null
            }
            if (parsed == null) invalid += field.key else put(field.key, parsed)
        }
    }
    return PerformanceValues(JsonObject(values), invalid)
}

private fun PerformanceDefinition.setupLabel(): String = description

private fun PerformanceRecord.displayDate(): String =
    (localDate?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
        ?: Instant.parse(recordedAt).atZone(ZoneId.systemDefault()).toLocalDate())
        .format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))

@Composable
internal fun PerformanceScreen(log: TrainingLog, ownerId: String, date: LocalDate, onBack: () -> Unit) {
    key(ownerId, date) { PerformanceScreenContent(log, ownerId, date, onBack) }
}

@Composable
private fun PerformanceScreenContent(log: TrainingLog, ownerId: String, date: LocalDate, onBack: () -> Unit) {
    var catalog by remember { mutableStateOf<List<PerformanceDefinition>?>(null) }
    var catalogError by remember { mutableStateOf(false) }
    var retryCatalog by remember { mutableIntStateOf(0) }
    var selectedKey by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingJson by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingRecord by remember { mutableStateOf<PendingLogWrite?>(null) }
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
            val saved = log.pendingPerformance(ownerId).firstOrNull { queued ->
                runCatching { apiJson.decodeFromString<PerformanceWrite>(queued.payload).localDate == date.toString() }
                    .getOrDefault(false)
            }
            pendingRecord = saved
            val definitions = log.definitions(ownerId)
            catalog = definitions
            if (saved != null) {
                val write = apiJson.decodeFromString<PerformanceWrite>(saved.payload)
                val definition = definitions.firstOrNull { it.id == write.definitionId }
                if (definition != null) {
                    pendingJson = apiJson.encodeToString(PendingPerformance(definition, write))
                    selectedKey = definition.id
                } else {
                    saveError = "The saved measurement's definition is not available. Its payload remains on this device."
                }
            } else if (pendingJson != null) {
                pendingJson = null
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            catalogError = true
        }
    }

    val pending = remember(pendingJson) { pendingJson?.let { runCatching { apiJson.decodeFromString<PendingPerformance>(it) }.getOrNull() } }
    LaunchedEffect(pendingJson, pending) {
        if (pendingJson != null && pending == null) pendingJson = null // Old pre-migration drafts cannot be replayed as new API writes.
    }
    val definition = pending?.definition ?: catalog?.let { list ->
        list.firstOrNull { it.id == selectedKey } ?: list.singleOrNull()
    }
    BackHandler(enabled = busy || historyOpen) {
        if (!busy) historyOpen = false
    }
    if (historyOpen && definition != null) {
        PerformanceHistoryScreen(log, ownerId, definition) { historyOpen = false }
        return
    }

    if (definition != null) {
        drafts.SaveableStateProvider("${definition.id}:${definition.version}") {
            PerformanceEditor(
                log, ownerId, date, definition, catalog.orEmpty(), busy, pending != null, saveError,
                confirmation, refreshPrevious, onBack,
                pendingState = pendingRecord?.state,
                onSelect = {
                    selectedKey = it
                    confirmation = false
                    saveError = null
                },
                onHistory = { historyOpen = true },
                onDiscardRejected = {
                    val saved = pendingRecord
                    if (saved != null) scope.launch {
                        log.discardPending(saved)
                        pendingRecord = null
                        pendingJson = null
                        saveError = null
                    }
                },
                onEdit = { confirmation = false; saveError = null },
            ) { values, notes, onSaved ->
                if (!busy) {
                    val write = pending?.write ?: PerformanceWrite(
                        definitionId = definition.id,
                        recordedAt = date.atTime(java.time.LocalTime.now())
                            .atZone(ZoneId.systemDefault()).toInstant().toString(),
                        localDate = date.toString(),
                        values = values,
                        notes = notes.trim(),
                        operationId = UUID.randomUUID().toString(),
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
                            pendingRecord = null
                            refreshPrevious++
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (http: HttpException) {
                            if (http.code() in 400..499 && http.code() !in setOf(408, 429)) {
                                saveError = http.paideuoMessage() ?: "Paideuo could not save this measurement."
                            } else {
                                saveError = "Could not confirm the save. Retry when connected."
                            }
                        } catch (_: Exception) {
                            saveError = "Could not confirm the save. Retry when connected."
                        } finally {
                            pendingRecord = log.pendingPerformance(ownerId)
                                .firstOrNull { it.key == write.operationId }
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
                pendingRecord?.let { saved ->
                    val rejected = saved.state == WriteState.Rejected.name
                    LogStatus(writeStateMessage(if (rejected) WriteState.Rejected else WriteState.Pending),
                        error = rejected)
                    if (!busy && rejected) {
                        WorkoutSecondaryButton("Discard rejected save") {
                            scope.launch {
                                log.discardPending(saved)
                                pendingRecord = null
                                pendingJson = null
                            }
                        }
                    } else if (!busy) {
                        WorkoutSecondaryButton("Retry saved measurement") {
                            busy = true
                            scope.launch {
                                try {
                                    log.record(ownerId, apiJson.decodeFromString<PerformanceWrite>(saved.payload))
                                    pendingRecord = null
                                    pendingJson = null
                                    confirmation = true
                                    retryCatalog++
                                } catch (cancelled: CancellationException) {
                                    throw cancelled
                                } catch (_: Exception) {
                                    pendingRecord = log.pendingPerformance(ownerId)
                                        .firstOrNull { it.key == saved.key }
                                } finally {
                                    busy = false
                                }
                            }
                        }
                    }
                }
                WorkoutSecondaryButton("Retry loading definitions") { retryCatalog++ }
            }
            catalog == null -> CircularProgressIndicator()
            catalog.orEmpty().isEmpty() -> Text("No measurement definitions are available.")
            else -> {
                Text("Choose a measurement", style = MaterialTheme.typography.titleMedium)
                catalog.orEmpty().forEach { protocol ->
                    ProtocolCard(protocol) { selectedKey = protocol.id }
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
private fun ProtocolCard(definition: PerformanceDefinition, onClick: (() -> Unit)? = null) {
    PaideuoPanel(
        highlighted = true,
        decoration = if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier,
    ) {
        PaideuoStatus("Measurement")
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(definition.name, Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall)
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
    definition: PerformanceDefinition,
    catalog: List<PerformanceDefinition>,
    busy: Boolean,
    pending: Boolean,
    saveError: String?,
    confirmation: Boolean,
    refreshPrevious: Int,
    onBack: () -> Unit,
    pendingState: String?,
    onSelect: (String) -> Unit,
    onHistory: () -> Unit,
    onDiscardRejected: () -> Unit,
    onEdit: () -> Unit,
    onSubmit: (JsonObject, String, () -> Unit) -> Unit,
) {
    var draftJson by rememberSaveable { mutableStateOf("{}") }
    var notes by rememberSaveable { mutableStateOf("") }
    var validationRequested by rememberSaveable { mutableStateOf(false) }
    var choosing by remember { mutableStateOf(false) }
    var previous by remember(log, ownerId, definition.id, definition.version, date) {
        mutableStateOf<Result<PerformanceRecord?>?>(null)
    }
    var retryPrevious by remember { mutableIntStateOf(0) }
    val draft = remember(draftJson) { apiJson.decodeFromString<JsonObject>(draftJson) }
    val fields = remember(definition, draft) { performanceValues(definition, draft) }

    LaunchedEffect(log, ownerId, definition.id, definition.version, date, refreshPrevious, retryPrevious) {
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
            if (confirmation) LogStatus(writeStateMessage(WriteState.Confirmed))
            if (pending && !busy) {
                val rejected = pendingState == WriteState.Rejected.name
                LogStatus(writeStateMessage(if (rejected) WriteState.Rejected else WriteState.Pending), error = rejected)
                if (rejected) {
                    WorkoutSecondaryButton("Discard rejected save and edit", onClick = onDiscardRejected)
                }
            }
            if (saveError != null) LogStatus(saveError, error = true)
            WorkoutPrimaryButton(
                when {
                    busy -> "Saving…"
                    pending -> "Retry save"
                    confirmation -> "Record another"
                    else -> "Save measurement"
                },
                enabled = !busy && (!pending || pendingState != WriteState.Rejected.name),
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
                        text = { Text(listOf(protocol.name, protocol.setupLabel()).filter(String::isNotEmpty).joinToString(" · ")) },
                        onClick = { choosing = false; onSelect(protocol.id) },
                    )
                }
            }
        }
        Text("Your result", style = MaterialTheme.typography.titleLarge)
        val input: @Composable (PerformanceField, Modifier) -> Unit = { field, modifier ->
            val value = draft[field.key]?.jsonPrimitive?.content.orEmpty()
            val change: (String) -> Unit = { next ->
                draftJson = JsonObject(draft + (field.key to JsonPrimitive(next))).toString()
                onEdit()
            }
            val invalid = validationRequested && field.key in fields.invalid
            val label = if (field.required) field.label else "${field.label} · optional"
            if (field.type == "enum") {
                LogChoices(label, value, field.choices.orEmpty().map { it to it }, editable, onChange = change)
                if (invalid) LogStatus("Choose ${field.label.lowercase()}.", error = true)
            } else {
                LogInput(
                    label, value, { change(it.take(if (field.type == "text") 500 else 64)) }, editable, modifier, field.unit,
                    keyboard = if (field.type == "text") KeyboardType.Text
                        else if (field.type == "duration") KeyboardType.Number else KeyboardType.Decimal,
                    signed = field.type == "number" && (field.min == null || field.min < 0),
                    error = if (invalid) field.validationHint() else null,
                    externalLabel = true,
                    multiline = field.type == "text",
                )
            }
        }
        val firstPair = definition.fields.take(2)
        val pairNumbers = firstPair.size == 2 && firstPair.all { it.type == "number" || it.type == "duration" }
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
                result.getOrNull() == null -> Text("No earlier attempts for this definition version.")
                else -> AttemptDetails(checkNotNull(result.getOrNull()), showProtocol = false)
            }
            TextButton(onClick = onHistory, enabled = !busy) { Text("View history") }
        }
    }
}

private fun PerformanceField.validationHint(): String =
    help ?: when (type) {
        "enum" -> "Choose one of the available values."
        "text" -> "Enter text of at most 500 characters."
        "duration" -> "Enter a positive whole number of seconds."
        else -> listOfNotNull(min?.let { "At least $it" }, max?.let { "At most $it" })
            .joinToString(" · ").ifBlank { "Enter a valid number." }
    }

@Composable
private fun AttemptDetails(attempt: PerformanceRecord, showProtocol: Boolean) {
    Text(attempt.displayDate(), style = MaterialTheme.typography.labelMedium)
    val snapshot = attempt.definitionSnapshot
    if (showProtocol) {
        Text("Version ${attempt.definitionVersion}", style = MaterialTheme.typography.labelMedium)
        snapshot?.let { Text(it.name) }
    }
    snapshot?.fields.orEmpty().forEach { field ->
        val raw = attempt.values[field.key]?.jsonPrimitive ?: return@forEach
        val value = raw.doubleOrNull?.targetNumber() ?: raw.content
        Text("${field.label} · " + listOfNotNull(value, field.unit).joinToString(" "),
            style = MaterialTheme.typography.bodyMedium)
    }
    attempt.notes?.takeIf { it.isNotBlank() }?.let { Text(it) }
}

@Composable
private fun PerformanceHistoryScreen(
    log: TrainingLog,
    ownerId: String,
    definition: PerformanceDefinition,
    onBack: () -> Unit,
) {
    var entries by remember { mutableStateOf<List<PerformanceRecord>?>(null) }
    var cursor by remember { mutableStateOf<String?>(null) }
    var request by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf(false) }
    LaunchedEffect(request) {
        loading = true
        error = false
        try {
            val page = log.history(ownerId, definition, cursor)
            entries = entries.orEmpty() + page.records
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
        WorkoutScreenTitle("Measurement history", "Performance log", definition.name)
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
