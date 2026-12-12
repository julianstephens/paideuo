package cloud.cyborgdev.paideuo

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import android.app.TimePickerDialog
import androidx.compose.ui.platform.LocalContext
import java.time.LocalTime
import java.time.ZoneId
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

internal enum class MealFormAction { Add, Edit, Eat, Review }

@Composable
internal fun MealFormScreen(
    controller: MealsController,
    date: LocalDate,
    action: MealFormAction,
    kind: MealKind,
    id: String?,
    onBack: () -> Unit,
    onSaved: (String) -> Unit,
    backLabel: String = "Meals",
    initialMeal: String? = null,
) {
    val save by controller.save.collectAsStateWithLifecycle()
    var stored by rememberSaveable {
        mutableStateOf(if (action != MealFormAction.Add) null else apiJson.encodeToString(
            MealDraft(date.toString(), kind, initialMeal ?: if (kind == MealKind.Planned) "Dinner" else "Snack"),
        ))
    }
    val operationId = rememberSaveable { UUID.randomUUID().toString() }
    var choosingFood by rememberSaveable { mutableStateOf(false) }
    var choosingInline by rememberSaveable { mutableStateOf(false) }
    var attempts by remember { mutableIntStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    val draft = remember(stored) { stored?.let { apiJson.decodeFromString<MealDraft>(it) } }
    val edit: (MealDraft) -> Unit = { stored = apiJson.encodeToString(it) }
    LaunchedEffect(operationId) {
        controller.clearSaveError()
        try {
            controller.savedNotice(operationId)?.let(onSaved)
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            // The save action can retry the local lookup.
        }
    }
    LaunchedEffect(attempts) {
        if (draft != null) return@LaunchedEffect
        failed = false
        try {
            val loaded = if (action == MealFormAction.Review) {
                controller.rejectedDraft(checkNotNull(id))
            } else {
                controller.entry(kind, checkNotNull(id)).also {
                    check(!it.canceled) { "Canceled food cannot be marked eaten." }
                }.draft(logEaten = action == MealFormAction.Eat)
            }
            edit(loaded)
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            failed = true
        }
    }
    BackHandler(enabled = save.busy) {}
    Box(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 20.dp, vertical = 8.dp)) {
        PaideuoScreen(
            header = {
                PaideuoHeader(backLabel, onBack, enabled = !save.busy, showTrain = false) {
                    if (draft != null && !save.busy) {
                        MealDateButton(LocalDate.parse(draft.date)) { edit(draft.copy(date = it.toString())) }
                    }
                }
            },
            footer = draft?.let {
                {
                    val label = when {
                        save.busy -> "Saving…"
                        it.entryId != null -> "Save changes"
                        it.kind == MealKind.Planned -> "Add to daily plan"
                        it.plannedId != null -> "Log eaten"
                        else -> "Log ${it.meal.lowercase().ifBlank { "food" }}"
                    }
                    WorkoutPrimaryButton(label, it.valid && !save.busy && !choosingFood && !choosingInline, PaideuoIcon.Check) {
                        controller.submit(it, id.takeIf { action == MealFormAction.Review }, operationId, onSaved)
                    }
                }
            },
            contentSpacing = 12.dp,
        ) {
            val heading = when {
                draft?.entryId != null || action == MealFormAction.Edit -> "Edit meal entry"
                draft?.plannedId != null || action == MealFormAction.Eat -> "Log planned food"
                draft?.kind == MealKind.Planned || draft == null && kind == MealKind.Planned -> "Plan a meal"
                else -> "Add to meals"
            }
            PaideuoTitle(heading, "Daily fuel")
            when {
                failed -> PaideuoPanel {
                    Text("Could not load this entry.")
                    WorkoutSecondaryButton("Retry") { attempts++ }
                }
                draft == null -> CircularProgressIndicator()
                else -> {
                    if (action == MealFormAction.Add || action == MealFormAction.Review &&
                        draft.entryId == null && draft.plannedId == null
                    ) {
                        MealKindPicker(draft.kind, "Log now", "Plan for later") { mode ->
                            if (mode != draft.kind && !save.busy) {
                                val meal = when {
                                    initialMeal != null -> draft.meal
                                    mode == MealKind.Planned && draft.meal == "Snack" -> "Dinner"
                                    mode == MealKind.Logged && draft.meal == "Dinner" -> "Snack"
                                    else -> draft.meal
                                }
                                edit(draft.copy(kind = mode, meal = meal))
                            }
                        }
                    }
                    MealLabelPicker(draft.meal, enabled = !save.busy) { edit(draft.copy(meal = it)) }
                    if (draft.kind == MealKind.Logged) {
                        MealConsumptionTime(draft, !save.busy) { edit(draft.copy(consumptionTime = it)) }
                    }
                    if (draft.entryId == null && draft.plannedId == null) {
                        if (draft.food == null || choosingFood || choosingInline) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(onClick = { choosingInline = false; choosingFood = true }, enabled = !save.busy && choosingInline) { Text("Food bank") }
                                OutlinedButton(onClick = { choosingInline = true; choosingFood = true }, enabled = !save.busy && !choosingInline) { Text("One-off food") }
                            }
                            if (choosingInline) {
                                InlineMealFoodForm(draft.food?.takeIf { it.bankId == null }, !save.busy) {
                                    edit(draft.copy(food = it))
                                    choosingInline = false
                                    choosingFood = false
                                }
                            } else {
                                MealFoodPicker(controller, enabled = !save.busy) {
                                    edit(draft.copy(food = it))
                                    choosingFood = false
                                }
                            }
                        } else {
                            TextButton(onClick = {
                                choosingFood = true
                                choosingInline = draft.food?.bankId == null
                            }, enabled = !save.busy) { Text(if (draft.food?.bankId == null) "Edit one-off food" else "Change food") }
                        }
                    }
                    if (!choosingFood && !choosingInline) draft.food?.let { food ->
                        SelectedMeal(food, draft, !save.busy, edit)
                    }
                    save.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                }
            }
        }
    }
}

@Composable
private fun MealLabelPicker(value: String, enabled: Boolean, onChange: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Text("Meal", style = MaterialTheme.typography.labelMedium)
    Box {
        OutlinedButton(
            onClick = { open = true }, enabled = enabled, modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.medium,
        ) {
            Text(value.ifBlank { "Unassigned" }, Modifier.weight(1f))
            PaideuoGlyph(PaideuoIcon.Forward)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            (mealLabels + value + "").distinct().forEach { meal ->
                DropdownMenuItem(text = { Text(meal.ifBlank { "Unassigned" }) }, onClick = {
                    onChange(meal)
                    open = false
                })
            }
        }
    }
}

@Composable
private fun MealFoodPicker(controller: MealsController, enabled: Boolean, onSelected: (MealFood) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    var browse by rememberSaveable { mutableStateOf(false) }
    var foods by remember(query, browse) { mutableStateOf(emptyList<MealFood>()) }
    var next by remember(query, browse) { mutableStateOf<String?>(null) }
    var after by remember(query, browse) { mutableStateOf<String?>(null) }
    var recent by remember(query, browse) { mutableStateOf(false) }
    var failed by remember(query, browse) { mutableStateOf(false) }
    var loading by remember(query, browse) { mutableStateOf(true) }
    var retry by remember { mutableIntStateOf(0) }
    LaunchedEffect(query, browse, after, retry) {
        failed = false
        loading = true
        try {
            if (query.isNotBlank() && after == null) delay(280)
            val recentFoods = if (query.isBlank() && !browse && after == null) controller.recent() else emptyList()
            recent = recentFoods.isNotEmpty()
            if (recent) {
                foods = recentFoods
                next = null
            } else {
                val page = controller.foods(query, after)
                foods = if (after == null) page.foods else (foods + page.foods).distinctBy { it.bankId }
                next = page.next.takeUnless { it == after }
            }
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            failed = true
        } finally {
            loading = false
        }
    }
    OutlinedTextField(
        query, { query = it.take(200) }, label = { Text("Search food bank") },
        enabled = enabled, singleLine = true, modifier = Modifier.fillMaxWidth(),
    )
    if (foods.isNotEmpty()) {
        Text(when {
            recent -> "Recent foods"
            query.isNotBlank() -> "Search results"
            else -> "Food bank"
        }, style = MaterialTheme.typography.titleLarge)
        LazyColumn(Modifier.heightIn(max = 280.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(foods, key = { checkNotNull(it.bankId) }) { food ->
                PaideuoPanel {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 42.dp).clickable(enabled = enabled) { onSelected(food) },
                        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically,
                    ) {
                        ScheduleGlyph("meal", PaideuoMint, Modifier.size(22.dp))
                        Column(Modifier.weight(1f)) {
                            Text(food.title, style = MaterialTheme.typography.titleMedium)
                            Text(food.serving, color = MaterialTheme.colorScheme.onSurfaceVariant,
                                style = MaterialTheme.typography.bodySmall)
                        }
                        food.macros["calories"]?.let { Text("${nutritionNumber(it.toBigDecimal())} kcal", color = PaideuoMint) }
                    }
                }
            }
        }
    }
    when {
        loading -> CircularProgressIndicator(Modifier.size(24.dp))
        failed -> {
            Text("Could not load foods.", color = MaterialTheme.colorScheme.error)
            WorkoutSecondaryButton("Retry") { retry++ }
        }
        recent -> WorkoutSecondaryButton("Browse food bank", enabled = enabled) { browse = true }
        next != null -> WorkoutSecondaryButton("Load more", enabled = enabled) { after = next }
        foods.isEmpty() -> Text("No foods found.", color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun SelectedMeal(food: MealFood, draft: MealDraft, enabled: Boolean, edit: (MealDraft) -> Unit) {
    var showOverrides by rememberSaveable { mutableStateOf(draft.overrides.isNotEmpty()) }
    val calories = mealAmount(NutritionMacro.Calories, food, draft.servingCount, draft.overrides)
    PaideuoPanel(highlighted = true) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            PaideuoStatus(if (draft.kind == MealKind.Planned) "Planned food" else "Selected", PaideuoIcon.Check)
            calories?.let { Text("${nutritionNumber(it)} kcal", color = PaideuoPale) }
        }
        Text(food.title, style = MaterialTheme.typography.titleMedium)
        Text(food.serving, color = MaterialTheme.colorScheme.onSurfaceVariant)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            NutritionMacro.entries.drop(1).forEach { macro ->
                val amount = mealAmount(macro, food, draft.servingCount, draft.overrides)
                val label = amount?.let { "${nutritionNumber(it)} ${macro.unit}" } ?: "Unknown"
                Text("${macro.label} · $label", style = MaterialTheme.typography.bodySmall)
            }
        }
    }
    OutlinedTextField(
        draft.quantity, { edit(draft.copy(quantity = it.take(12))) },
        modifier = Modifier.fillMaxWidth(),
        label = { Text("Servings") }, enabled = enabled, singleLine = true,
        isError = draft.servingCount == null,
        supportingText = if (draft.servingCount == null) {
            { Text("Use 0–1,000 servings with up to three decimal places.") }
        } else null,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
    )
    TextButton(onClick = { showOverrides = !showOverrides }, enabled = enabled) {
        Text(if (showOverrides) "Hide macro overrides" else "Macro overrides")
    }
    if (showOverrides) {
        Text("Overrides apply to the whole entry.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        NutritionMacro.entries.forEach { macro ->
            val key = macro.key
            val override = draft.overrides[key]
            val unknown = key in draft.overrides && override == null
            val estimated = mealAmount(macro, food, draft.servingCount, emptyMap())
            OutlinedTextField(
                override.orEmpty(),
                onValueChange = {
                    val updated = if (it.isBlank()) draft.overrides - key else draft.overrides + (key to it.take(14))
                    edit(draft.copy(overrides = updated))
                },
                label = { Text("${macro.label} (${macro.unit})") }, modifier = Modifier.fillMaxWidth(),
                enabled = enabled, singleLine = true,
                placeholder = { Text(if (unknown) "Unknown" else estimated?.let(::nutritionNumber) ?: "Unknown estimate") },
                isError = override != null && nutritionDecimal(override, 1_000_000) == null,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            )
            Row {
                TextButton(onClick = { edit(draft.copy(overrides = draft.overrides - key)) },
                    enabled = enabled && key in draft.overrides) { Text("Use estimate") }
                TextButton(onClick = { edit(draft.copy(overrides = draft.overrides + (key to null))) },
                    enabled = enabled && !unknown) { Text("Mark unknown") }
            }
        }
    }
}

@Composable
private fun MealConsumptionTime(draft: MealDraft, enabled: Boolean, onChange: (String) -> Unit) {
    val context = LocalContext.current
    val zone = draft.entryTimezone?.let(ZoneId::of) ?: ZoneId.systemDefault()
    val selected = draft.consumptionTime?.takeIf { it.isNotEmpty() }?.let(LocalTime::parse)
    Text("Time eaten (optional)", style = MaterialTheme.typography.labelMedium)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedButton(
            onClick = {
                val initial = selected ?: LocalTime.now(zone)
                TimePickerDialog(context, { _, hour, minute ->
                    onChange(LocalTime.of(hour, minute).toString())
                }, initial.hour, initial.minute, android.text.format.DateFormat.is24HourFormat(context)).show()
            },
            enabled = enabled, modifier = Modifier.weight(1f),
        ) {
            Text(selected?.format(java.time.format.DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT))
                ?: if (draft.consumptionTime == null && draft.entryId == null && draft.plannedId == null &&
                    draft.date == LocalDate.now(zone).toString()) "Current time on save" else "Choose time")
        }
        TextButton(onClick = { onChange("") }, enabled = enabled && draft.consumptionTime != "") { Text("Clear") }
    }
    Text(zone.id, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    if (!draft.validTime) Text("Choose a valid local time. This time may be skipped by daylight saving.",
        color = MaterialTheme.colorScheme.error)
}

@Composable
private fun InlineMealFoodForm(initial: MealFood?, enabled: Boolean, onSelected: (MealFood) -> Unit) {
    var title by rememberSaveable { mutableStateOf(initial?.title.orEmpty()) }
    var serving by rememberSaveable { mutableStateOf(initial?.serving ?: "1 serving") }
    var size by rememberSaveable { mutableStateOf(initial?.servingSize?.let(::nutritionInput) ?: "1") }
    var unit by rememberSaveable { mutableStateOf(initial?.servingUnit ?: "serving") }
    var calories by rememberSaveable { mutableStateOf(initial?.macros?.get("calories")?.let(::nutritionInput).orEmpty()) }
    var protein by rememberSaveable { mutableStateOf(initial?.macros?.get("protein")?.let(::nutritionInput).orEmpty()) }
    var carbs by rememberSaveable { mutableStateOf(initial?.macros?.get("carbohydrate")?.let(::nutritionInput).orEmpty()) }
    var fat by rememberSaveable { mutableStateOf(initial?.macros?.get("fat")?.let(::nutritionInput).orEmpty()) }
    val values = listOf(calories, protein, carbs, fat)
    val amounts = NutritionMacro.entries.zip(values).mapNotNull { (macro, value) ->
        nutritionDecimal(value, 1_000_000)?.let { macro.key to it.toDouble() }
    }.toMap()
    val food = MealFood(title.trim(), serving.trim(), macros = amounts,
        servingSize = nutritionDecimal(size, 1000)?.toDouble() ?: -1.0, servingUnit = unit.trim())
    PaideuoPanel {
        Text("One-off food", style = MaterialTheme.typography.titleLarge)
        Text("Saved with this entry only, not added to the food bank.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedTextField(title, { title = it.take(200) }, label = { Text("Food name") },
            enabled = enabled, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(serving, { serving = it.take(200) }, label = { Text("Serving description") },
            enabled = enabled, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(size, { size = it.take(12) }, label = { Text("Serving size") },
            enabled = enabled, singleLine = true, modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            isError = nutritionDecimal(size, 1000) == null)
        OutlinedTextField(unit, { unit = it.take(100) }, label = { Text("Serving unit") },
            enabled = enabled, singleLine = true, modifier = Modifier.fillMaxWidth())
        Text("Macros per serving", style = MaterialTheme.typography.titleMedium)
        Text("Leave unknown amounts blank.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        NutritionMacro.entries.forEachIndexed { index, macro ->
            OutlinedTextField(values[index], { value ->
                when (macro) {
                    NutritionMacro.Calories -> calories = value.take(14)
                    NutritionMacro.Protein -> protein = value.take(14)
                    NutritionMacro.Carbs -> carbs = value.take(14)
                    NutritionMacro.Fat -> fat = value.take(14)
                }
            }, label = { Text("${macro.label} (${macro.unit})") },
                enabled = enabled, singleLine = true, modifier = Modifier.fillMaxWidth(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                isError = values[index].isNotBlank() && nutritionDecimal(values[index], 1_000_000) == null)
        }
        WorkoutSecondaryButton("Use one-off food", enabled = enabled && food.validInline &&
            values.all { it.isBlank() || nutritionDecimal(it, 1_000_000) != null }) {
            onSelected(food)
        }
    }
}
