package cloud.cyborgdev.paideuo

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import cloud.cyborgdev.paideuo.contracts.models.GoogleHealthRecoveryDay
import cloud.cyborgdev.paideuo.contracts.models.GoogleHealthWeightSource
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive
import retrofit2.HttpException

private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
private const val WEIGHT = "morningWeightKg"
private const val WEIGHT_ID = "googleHealthWeightId"

internal enum class CheckInKind { Decimal, Whole, Rating, Choice, Notes }

internal data class CheckInField(
    val key: String,
    val label: String,
    val kind: CheckInKind,
    val unit: String? = null,
    val min: Double = 0.0,
    val max: Double = Double.POSITIVE_INFINITY,
    val choices: List<Pair<String, String>> = emptyList(),
    val hint: String? = null,
) {
    fun display(entry: JsonObject?, minutes: Boolean): String {
        val raw = entry?.get(key)?.jsonPrimitive ?: return ""
        if (kind == CheckInKind.Decimal) {
            val number = raw.doubleOrNull ?: return ""
            return if (key == "sleepHours" && minutes) {
                BigDecimal.valueOf(number * 60).setScale(8, RoundingMode.HALF_UP)
                    .stripTrailingZeros().toPlainString()
            } else number.targetNumber()
        }
        return raw.contentOrNull.orEmpty()
    }

    // JsonNull is an explicit clear. Kotlin null indicates an invalid draft value.
    fun parse(raw: String, minutes: Boolean): JsonPrimitive? {
        val value = raw.trim()
        if (value.isEmpty()) return JsonNull
        return when (kind) {
            CheckInKind.Decimal -> value.decimalOrNull()
                ?.let { if (key == "sleepHours" && minutes) it / 60 else it }
                ?.takeIf { it.isFinite() && it in min..max }?.let(::JsonPrimitive)
            CheckInKind.Whole, CheckInKind.Rating -> value.toLongOrNull()
                ?.takeIf { it in min.toLong()..max.toLong().coerceAtMost(MAX_SAFE_INTEGER) }
                ?.let(::JsonPrimitive)
            CheckInKind.Choice -> value.takeIf { text -> choices.any { it.first == text } }?.let(::JsonPrimitive)
            CheckInKind.Notes -> value.takeIf { it.length <= 10_000 }?.let(::JsonPrimitive)
        }
    }
}

private fun rating(key: String, label: String, hint: String? = null) =
    CheckInField(key, label, CheckInKind.Rating, min = 1.0, max = 5.0, hint = hint)

internal val recoveryCheckIn = listOf(
    CheckInField("sleepHours", "Sleep last night", CheckInKind.Decimal, "hours", max = 24.0),
    rating("readiness", "How ready do you feel to train?", "1 Very unready · 5 Fully ready"),
    rating("sleepQuality", "Sleep quality", "1 Very poor · 5 Very restful"),
    rating("fatigue", "Fatigue", "1 Fresh · 5 Extremely fatigued"),
    rating("soreness", "Muscle soreness", "1 No soreness · 5 Very sore"),
    CheckInField("restingHeartRate", "Resting heart rate", CheckInKind.Whole, "BPM", min = 1.0),
)

internal val nutritionCheckIn = listOf(
    rating("energy", "How was your energy today?", "1 Very low · 5 Very high"),
    CheckInField("nutritionAdequacy", "Nutrition adequacy", CheckInKind.Choice, choices = listOf(
        "adequate" to "Adequate", "likely_insufficient" to "Likely insufficient", "unsure" to "Unsure",
    )),
    CheckInField("trainingFueling", "Training fueling", CheckInKind.Choice, choices = listOf(
        "adequate" to "Adequate", "inadequate" to "Inadequate", "not_applicable" to "Not applicable", "unsure" to "Unsure",
    )),
    CheckInField("calories", "Calories consumed", CheckInKind.Decimal, "kcal"),
    CheckInField("proteinGrams", "Protein intake", CheckInKind.Decimal, "g"),
    CheckInField("skippedMeals", "Skipped meals", CheckInKind.Whole),
    CheckInField(WEIGHT, "Morning body weight", CheckInKind.Decimal, "kg", min = 0.01),
    rating("hunger", "Hunger", "1 Very little · 5 Very hungry"),
    rating("digestion", "Digestion", "1 Very uncomfortable · 5 Very comfortable"),
    rating("trainingRecovery", "Training recovery", "1 Poorly recovered · 5 Fully recovered"),
    CheckInField("mealTiming", "Meal timing", CheckInKind.Notes),
)

internal val checkInNotes = listOf(
    CheckInField("notes", "Recovery notes", CheckInKind.Notes),
    CheckInField("nutritionNotes", "Nutrition notes", CheckInKind.Notes),
)

internal data class CheckInPatch(val fields: JsonObject, val invalid: Set<String>)

internal fun checkInPatch(day: CheckInDay, drafts: JsonObject): CheckInPatch {
    val invalid = mutableSetOf<String>()
    val suggestionId = drafts.string(WEIGHT_ID)
    val fields = buildMap {
        for (field in recoveryCheckIn + nutritionCheckIn + checkInNotes) {
            val draft = drafts[field.key]?.jsonPrimitive?.content ?: continue
            if (field.key in day.disabled) continue
            val value = field.display(day.entry, day.sleepInMinutes)
            if (field.key == WEIGHT && suggestionId != null && value.isNotEmpty() &&
                suggestionId != day.entry.weightSourceId()
            ) {
                invalid += WEIGHT
                continue
            }
            if (draft == value) continue
            val parsed = field.parse(draft, day.sleepInMinutes)
            if (parsed == null) invalid += field.key
            else if (!matchesCheckIn(parsed, day.entry?.get(field.key)?.jsonPrimitive)) put(field.key, parsed)
        }
        if (suggestionId != null && get(WEIGHT) != null && get(WEIGHT) != JsonNull) {
            put(WEIGHT_ID, JsonPrimitive(suggestionId))
        }
    }
    return CheckInPatch(JsonObject(fields), invalid)
}

private fun JsonObject?.weightSourceId() = (this?.get("weightSource") as? JsonObject)?.string("readingId")

internal fun updateCheckInDraft(drafts: JsonObject, field: String, value: String): JsonObject {
    val fields = if (field == WEIGHT) drafts - WEIGHT_ID else drafts
    return JsonObject(fields + (field to JsonPrimitive(value)))
}

private fun matchesCheckIn(value: JsonPrimitive, saved: JsonPrimitive?): Boolean = when {
    value == JsonNull -> saved?.contentOrNull.isNullOrEmpty()
    value.isString -> saved?.contentOrNull == value.content
    else -> saved?.doubleOrNull == value.doubleOrNull
}

@Composable
internal fun CheckInScreen(log: TrainingLog, ownerId: String, date: LocalDate) {
    key(ownerId, date) { CheckInEditor(log, ownerId, date) }
}

@Composable
private fun CheckInEditor(log: TrainingLog, ownerId: String, date: LocalDate) {
    var day by remember { mutableStateOf<CheckInDay?>(null) }
    var draftJson by rememberSaveable { mutableStateOf("{}") }
    var saveMessage by rememberSaveable { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    var googleHealthRetry by remember { mutableIntStateOf(0) }
    var googleHealth by remember { mutableStateOf<GoogleHealthRecoveryDay?>(null) }
    var googleHealthFailed by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var pending by remember { mutableStateOf<PendingLogWrite?>(null) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(log, ownerId, date, googleHealthRetry) {
        try {
            googleHealth = log.checkInGoogleHealth(ownerId, date)
            googleHealthFailed = false
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            googleHealthFailed = true
        }
    }

    LaunchedEffect(log, ownerId, date, retry) {
        error = null
        try {
            pending = log.pendingCheckIn(ownerId, date)
            val loaded = log.checkIn(ownerId, date)
            val queued = log.pendingCheckIn(ownerId, date)
            day = loaded
            pending = queued
            if (queued != null) {
                val payload = apiJson.decodeFromString<JsonObject>(queued.payload)
                val all = recoveryCheckIn + nutritionCheckIn + checkInNotes
                draftJson = JsonObject(payload.mapValues { (key, raw) ->
                    val field = all.firstOrNull { it.key == key }
                    val text = if (raw == JsonNull) "" else field?.display(
                        JsonObject(mapOf(key to raw)), loaded.sleepInMinutes,
                    ) ?: raw.jsonPrimitive.content
                    JsonPrimitive(text)
                }).toString()
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "Could not load check-in fields. Try again."
        }
    }

    val current = day
    val drafts = remember(draftJson) { apiJson.decodeFromString<JsonObject>(draftJson) }
    val patch = remember(current, drafts) { current?.let { checkInPatch(it, drafts) } }
    val disabled = current?.disabled.orEmpty()
    val syncedKeys = buildSet {
        if (googleHealth?.readings?.any {
            it.category == cloud.cyborgdev.paideuo.contracts.models.GoogleHealthRecoveryReading.Category.sleep &&
                (it.value != null || it.intervalMinutes != null)
        } == true) add("sleepHours")
        if (googleHealth?.readings?.any {
            it.category == cloud.cyborgdev.paideuo.contracts.models.GoogleHealthRecoveryReading.Category.restingHeartRate &&
                it.value != null
        } == true) add("restingHeartRate")
    }
    // Keep already-entered manual measurements visible. Synced data never silently replaces a saved value.
    val visibleRecovery = recoveryCheckIn.filterNot { field ->
        field.key in disabled || (field.key in syncedKeys &&
            field.display(day?.entry, day?.sleepInMinutes ?: false).isEmpty() &&
            field.key !in remember(draftJson) { apiJson.decodeFromString<JsonObject>(draftJson) })
    }
    val visibleNutrition = nutritionCheckIn.filterNot { it.key in disabled }
    val visibleNotes = checkInNotes.filterNot { it.key in disabled }
    val update: (CheckInField, String) -> Unit = { field, value ->
        draftJson = updateCheckInDraft(drafts, field.key, value).toString()
        saveMessage = null
        error = null
    }

    val footer: (@Composable () -> Unit)? = if (
        current != null && (visibleRecovery.isNotEmpty() || visibleNutrition.isNotEmpty() || visibleNotes.isNotEmpty())
    ) {
        {
            error?.let { LogStatus(it, error = true) }
            saveMessage?.let { LogStatus(it) }
            pending?.let { queued ->
                val rejected = queued.state == WriteState.Rejected.name
                LogStatus(writeStateMessage(if (rejected) WriteState.Rejected else WriteState.Pending), error = rejected)
                if (!busy && rejected) {
                    WorkoutSecondaryButton("Discard rejected save and edit") {
                        scope.launch {
                            log.discardPending(queued)
                            pending = null
                            error = null
                            if (WEIGHT_ID in drafts) {
                                draftJson = JsonObject(drafts - WEIGHT_ID - WEIGHT).toString()
                                day = null
                                retry++
                                googleHealthRetry++
                            }
                        }
                    }
                }
            }
            WorkoutPrimaryButton(
                if (busy) "Saving…" else if (pending != null) "Retry saved check-in" else "Save check-in",
                !busy && (if (pending != null) pending?.state != WriteState.Rejected.name
                    else patch != null && patch.fields.isNotEmpty() && patch.invalid.isEmpty()),
                PaideuoIcon.Check,
            ) {
                val fields = pending?.let { apiJson.decodeFromString<JsonObject>(it.payload) }
                    ?: checkNotNull(patch).fields
                busy = true
                error = null
                saveMessage = null
                scope.launch {
                    try {
                        val saved = log.saveCheckIn(ownerId, date, fields)
                        val skipped = fields.filter { (key, value) ->
                            if (key == WEIGHT_ID) value.jsonPrimitive.content != saved.weightSourceId()
                            else !matchesCheckIn(value.jsonPrimitive, saved[key]?.jsonPrimitive)
                        }.keys
                        day = current.copy(entry = saved)
                        pending = null
                        val remaining = if (WEIGHT_ID in skipped && WEIGHT !in skipped) {
                            skipped - WEIGHT_ID
                        } else skipped
                        draftJson = JsonObject(drafts.filterKeys { it in remaining }).toString()
                        googleHealthRetry++
                        if (skipped.isEmpty()) {
                            saveMessage = "Check-in saved."
                        } else {
                            val preferences = log.checkInPreferences(ownerId)
                            day = CheckInDay(saved, preferences)
                            error = if (WEIGHT_ID in skipped && WEIGHT !in skipped) {
                                "The Google Health suggestion was not applied. Review your saved weight."
                            } else {
                                "Check-in settings changed. Review the available fields."
                            }
                        }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (http: HttpException) {
                        error = http.paideuoMessage() ?: "Could not complete the save. Try again."
                    } catch (failure: Exception) {
                        error = if (failure is LocalWriteFailure) failure.message
                            else "Could not confirm this save. The local status is shown below; retry when available."
                    } finally {
                        pending = log.pendingCheckIn(ownerId, date)
                        busy = false
                    }
                }
            }
        }
    } else null

    PaideuoScreen(header = { PaideuoHeader() }, footer = footer) {
        WorkoutScreenTitle("Recovery", "Daily check-in", date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)))
        if (current == null) {
            if (error == null) CircularProgressIndicator()
            else {
                pending?.let { queued ->
                    LogStatus(writeStateMessage(if (queued.state == WriteState.Rejected.name)
                        WriteState.Rejected else WriteState.Pending),
                        error = queued.state == WriteState.Rejected.name)
                    if (queued.state == WriteState.Rejected.name && !busy) {
                        WorkoutSecondaryButton("Discard rejected save") {
                            scope.launch {
                                log.discardPending(queued)
                                pending = null
                                error = null
                                retry++
                            }
                        }
                    }
                    if (queued.state != WriteState.Rejected.name && !busy) {
                        WorkoutSecondaryButton("Retry saved check-in") {
                            busy = true
                            scope.launch {
                                try {
                                    log.saveCheckIn(ownerId, date, apiJson.decodeFromString<JsonObject>(queued.payload))
                                    pending = null
                                    retry++
                                } catch (cancelled: CancellationException) {
                                    throw cancelled
                                } catch (_: Exception) {
                                    pending = log.pendingCheckIn(ownerId, date)
                                } finally {
                                    busy = false
                                }
                            }
                        }
                    }
                }
                LogStatus(checkNotNull(error), error = true)
                WorkoutSecondaryButton("Retry") { retry++ }
            }
            return@PaideuoScreen
        }

        if (visibleRecovery.isEmpty() && visibleNutrition.isEmpty() && visibleNotes.isEmpty()) {
            Text("All check-in fields are hidden. Manage them in Paideuo’s web settings.")
        }
        googleHealth?.let { GoogleHealthCheckInReadings(it, showWeight = WEIGHT !in disabled) }
        if (googleHealthFailed) {
            LogStatus("Google Health readings are unavailable.")
            WorkoutSecondaryButton("Retry Google Health readings", onClick = { googleHealthRetry++ })
        }
        if (visibleRecovery.isNotEmpty()) PaideuoPanel {
            PaideuoStatus("How you feel")\n            Text("Device measurements do not replace your assessment.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            visibleRecovery.forEach { field ->
                CheckInControl(field, drafts, current, !busy && pending == null, field.key in patch?.invalid.orEmpty(), update)
            }
        }
        if (visibleNutrition.isNotEmpty()) PaideuoPanel {
            PaideuoStatus("Nutrition")
            val editable = !busy && pending == null
            visibleNutrition.forEach { field ->
                CheckInControl(field, drafts, current, editable, field.key in patch?.invalid.orEmpty(), update)
                if (field.key == WEIGHT) {
                    val suggestion = googleHealth?.weightSuggestion
                    val value = suggestion?.value
                    if (suggestion != null && value != null && !googleHealthFailed &&
                        WEIGHT !in drafts && field.display(current.entry, current.sleepInMinutes).isEmpty()
                    ) {
                        WorkoutSecondaryButton("Use Google Health weight · ${value.targetNumber()} kg", enabled = editable) {
                            draftJson = JsonObject(drafts + mapOf(
                                WEIGHT to JsonPrimitive(value.targetNumber()),
                                WEIGHT_ID to JsonPrimitive(suggestion.id),
                            )).toString()
                            saveMessage = null
                            error = null
                        }
                        GoogleHealthCheckInDetail(suggestion.provenance())
                    } else if (suggestion != null && suggestion.id == drafts.string(WEIGHT_ID)) {
                        GoogleHealthCheckInDetail(suggestion.provenance())
                    } else if (WEIGHT !in drafts) {
                        (current.entry?.get("weightSource") as? JsonObject)?.let {
                            val savedSource = apiJson.decodeFromJsonElement<GoogleHealthWeightSource>(it)
                            GoogleHealthCheckInDetail(savedSource.provenance())
                        }
                    }
                    googleHealth?.weightExportState?.let {
                        GoogleHealthCheckInDetail("Google Health export · ${googleHealthSyncStatus(it)}")
                    }
                }
            }
        }
        visibleNotes.forEach { field -> CheckInControl(field, drafts, current, !busy && pending == null, false, update) }
    }
}

@Composable
private fun CheckInControl(
    field: CheckInField,
    drafts: JsonObject,
    day: CheckInDay,
    enabled: Boolean,
    invalid: Boolean,
    onChange: (CheckInField, String) -> Unit,
) {
    val value = drafts[field.key]?.jsonPrimitive?.content ?: field.display(day.entry, day.sleepInMinutes)
    val update: (String) -> Unit = { onChange(field, it) }
    when (field.kind) {
        CheckInKind.Rating -> {
            Text(field.label, style = MaterialTheme.typography.titleSmall)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                (1..5).forEach {
                    PaideuoChoice("$it", value == "$it", enabled, Modifier.weight(1f)) { update("$it") }
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                field.hint?.let {
                    Text(
                        it, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (value.isNotBlank()) {
                    TextButton(
                        onClick = { update("") }, enabled = enabled,
                        modifier = Modifier.semantics { contentDescription = "Clear rating for ${field.label}" },
                    ) { Text("Clear") }
                }
            }
        }
        CheckInKind.Choice -> LogChoices(field.label, value, field.choices, enabled, onChange = update)
        CheckInKind.Notes -> LogInput(
            "${field.label} · optional", value, { update(it.take(10_000)) }, enabled, multiline = true,
        )
        else -> LogInput(
            field.label, value, { update(it.take(64)) }, enabled,
            unit = if (field.key == "sleepHours" && day.sleepInMinutes) "min" else field.unit,
            keyboard = if (field.kind == CheckInKind.Whole) KeyboardType.Number else KeyboardType.Decimal,
            error = if (invalid) "Enter a valid ${field.label.lowercase()}." else null,
        )
    }
}
