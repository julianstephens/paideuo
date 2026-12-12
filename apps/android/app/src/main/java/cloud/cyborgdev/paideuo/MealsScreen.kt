package cloud.cyborgdev.paideuo

import android.app.DatePickerDialog
import android.widget.Toast
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Composable
internal fun MealsScreen(
    controller: MealsController,
    ownerId: String,
    onAdd: (LocalDate, MealKind, String?) -> Unit,
    onEntry: (MealEntry, Boolean) -> Unit,
    onReview: (PendingNutritionWrite) -> Unit,
) {
    var selectedDate by rememberSaveable { mutableStateOf(LocalDate.now().toString()) }
    var kind by rememberSaveable { mutableStateOf(MealKind.Logged) }
    val date = LocalDate.parse(selectedDate)
    val state by controller.day.collectAsStateWithLifecycle()
    val save by controller.save.collectAsStateWithLifecycle()
    val pending by remember(ownerId, controller) { controller.pending(ownerId) }
        .collectAsStateWithLifecycle(initialValue = emptyList())
    val context = LocalContext.current
    LaunchedEffect(date) {
        val current = controller.day.value
        if (current.date != date || (current.day == null && !current.loading && current.error == null)) {
            controller.load(date)
        }
    }
    val data = state.day?.takeIf { it.date == date }
    val logged = data?.logged.orEmpty()
    val planned = data?.planned.orEmpty()
    val plannedCount = planned.count { !it.canceled }
    val linked = logged.mapNotNullTo(mutableSetOf()) { it.plannedId }
    val shown = if (kind == MealKind.Logged) logged else planned
    val next = planned.filter { !it.canceled && it.id !in linked }.sortedBy { it.order }.take(3)

    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 20.dp, vertical = 8.dp)) {
        PaideuoHeader()
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            item {
                PaideuoTitle("Meals", "Daily fuel")
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    LargeIconButton(R.drawable.ic_arrow_back, "Previous day") { selectedDate = date.minusDays(1).toString() }
                    MealDateButton(date, Modifier.weight(1f)) { selectedDate = it.toString() }
                    LargeIconButton(R.drawable.ic_arrow_forward, "Next day") { selectedDate = date.plusDays(1).toString() }
                }
            }
            if (pending.isNotEmpty()) {
                item { Text("Pending saves", style = MaterialTheme.typography.titleLarge) }
                items(pending, key = { "pending-${it.operationId}" }) { write ->
                    val draft = remember(write.draft) { apiJson.decodeFromString<MealDraft>(write.draft) }
                    PaideuoPanel {
                        Text(draft.food?.title.orEmpty(), style = MaterialTheme.typography.titleMedium)
                        Text(
                            "${LocalDate.parse(write.date).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))} · " +
                                if (draft.kind == MealKind.Planned) "Planned" else "Logged",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        write.error?.let { Text(it) }
                        WorkoutSecondaryButton(if (write.rejected) "Review" else "Retry save", enabled = !save.busy) {
                            if (write.rejected) onReview(write)
                            else controller.retry(write.operationId) {
                                Toast.makeText(context, it, Toast.LENGTH_SHORT).show()
                            }
                        }
                    }
                }
            }
            save.error?.let { error -> item { Text(error, color = MaterialTheme.colorScheme.error) } }
            if (state.date == date && state.error != null) {
                item {
                    PaideuoPanel {
                        Text(checkNotNull(state.error), color = MaterialTheme.colorScheme.error)
                        TextButton(onClick = { controller.load(date) }) { Text("Retry") }
                    }
                }
            }
            data?.let { day ->
                item { DailyTargets(day) }
                item {
                    MealKindPicker(kind, "Logged · ${day.consumedCount}", "Planned · $plannedCount") { kind = it }
                }
                item {
                    Text(
                        if (kind == MealKind.Logged) "Meal log" else "Daily plan",
                        modifier = Modifier.padding(top = 8.dp),
                        style = MaterialTheme.typography.titleLarge,
                    )
                }
                if (shown.isEmpty()) item(key = "empty-meals") {
                    EmptyMealShortcuts(kind, enabled = !save.busy) { meal -> onAdd(date, kind, meal) }
                }
                val groups = shown.groupBy { it.meal?.trim()?.takeIf(String::isNotEmpty) }.entries.sortedWith(
                    compareBy({ mealLabels.indexOf(it.key).takeIf { index -> index >= 0 } ?: mealLabels.size },
                        { it.key.orEmpty() }),
                )
                groups.forEach { (meal, entries) ->
                    item(key = "group-${meal ?: ""}") {
                        Text(meal ?: "Unassigned", style = MaterialTheme.typography.titleMedium)
                    }
                    val ordered = if (kind == MealKind.Planned) entries.sortedBy { it.order }
                        else entries.sortedBy { entry -> entry.consumedAt?.let { runCatching { java.time.OffsetDateTime.parse(it).toInstant() }.getOrNull() } ?: java.time.Instant.MAX }
                    items(ordered, key = { "entry-${it.id}" }) { entry ->
                        MealEntryCard(entry, entry.id in linked, onEntry)
                    }
                }
                if (kind == MealKind.Logged && next.isNotEmpty()) {
                    item { Text("Planned next", style = MaterialTheme.typography.titleLarge) }
                    items(next, key = { "preview-${it.id}" }) { entry ->
                        MealEntryCard(entry, false, onEntry, entry.meal)
                    }
                }
            }
            if (state.date != date || state.loading) item {
                Box(Modifier.fillMaxWidth().padding(vertical = 14.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(24.dp))
                }
            }
        }
        if (data == null || shown.isNotEmpty()) {
            val label = if (kind == MealKind.Logged) "Add to meals" else "Plan a meal"
            Box(Modifier.padding(top = 8.dp)) {
                WorkoutPrimaryButton(label, !save.busy, PaideuoIcon.Plus) { onAdd(date, kind, null) }
            }
        }
    }
}

@Composable
private fun EmptyMealShortcuts(kind: MealKind, enabled: Boolean, onAdd: (String) -> Unit) {
    PaideuoPanel {
        Text(
            if (kind == MealKind.Logged) "No food logged for this day" else "No food planned for this day",
            style = MaterialTheme.typography.titleMedium,
        )
        Text(
            if (kind == MealKind.Logged) "Choose a meal to log food." else "Choose a meal to plan food.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        mealLabels.chunked(2).forEach { meals ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                meals.forEach { meal ->
                    OutlinedButton(
                        onClick = { onAdd(meal) },
                        enabled = enabled,
                        modifier = Modifier.weight(1f).heightIn(min = 52.dp),
                        shape = MaterialTheme.shapes.medium,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                    ) {
                        PaideuoGlyph(PaideuoIcon.Plus)
                        Text(meal, Modifier.padding(start = 6.dp))
                    }
                }
            }
        }
    }
}

@Composable
internal fun MealDateButton(date: LocalDate, modifier: Modifier = Modifier, onDate: (LocalDate) -> Unit) {
    val context = LocalContext.current
    TextButton(
        modifier = modifier,
        onClick = {
            DatePickerDialog(context, { _, year, month, day ->
                onDate(LocalDate.of(year, month + 1, day))
            }, date.year, date.monthValue - 1, date.dayOfMonth).show()
        },
    ) { Text(date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))) }
}

@Composable
internal fun MealKindPicker(kind: MealKind, logged: String, planned: String, onSelect: (MealKind) -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        PaideuoChoice(logged, kind == MealKind.Logged, true, Modifier.weight(1f)) { onSelect(MealKind.Logged) }
        PaideuoChoice(planned, kind == MealKind.Planned, true, Modifier.weight(1f)) { onSelect(MealKind.Planned) }
    }
}

@Composable
private fun DailyTargets(day: MealsDay) {
    PaideuoPanel {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween) {
            PaideuoStatus(if (day.targets.isEmpty()) "Daily totals" else "Daily targets")
            if (day.hasProgramTarget && day.targets.isNotEmpty()) Text("From program", style = MaterialTheme.typography.labelMedium, color = PaideuoPale)
        }
        DailyMacro(day, NutritionMacro.Calories, showLabel = false)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            NutritionMacro.entries.drop(1).forEach { macro ->
                Column(Modifier.weight(1f)) { DailyMacro(day, macro, showLabel = true) }
            }
        }
    }
}

@Composable
private fun DailyMacro(day: MealsDay, macro: NutritionMacro, showLabel: Boolean) {
    val total = day.consumedTotals[macro]
    val target = day.targets[macro]
    val actual = total?.subtotal
    val amount = actual?.let { nutritionNumber(it.toBigDecimal()) }
        ?: if (day.consumedCount == 0) "—" else "Unknown"
    val value = listOfNotNull(amount, target?.let { nutritionNumber(it.toBigDecimal()) }).joinToString(" / ")
    if (showLabel) Text(macro.label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Text("$value ${macro.unit}", style = if (showLabel) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.headlineMedium)
    if (actual != null && total.knownCount < day.consumedCount) {
        Text("Partial", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    if (target != null && target > 0 && actual != null) {
        PaideuoProgress({ (actual / target).toFloat().coerceIn(0f, 1f) })
    }
}

@Composable
private fun MealEntryCard(
    entry: MealEntry,
    logged: Boolean,
    onEntry: (MealEntry, Boolean) -> Unit,
    mealLabel: String? = null,
) {
    PaideuoPanel {
        val calories = mealAmount(NutritionMacro.Calories, entry.food, entry.quantity.toBigDecimal(), entry.overrides)
        Row(
            Modifier.fillMaxWidth().heightIn(min = 42.dp).clickable(enabled = !entry.canceled) { onEntry(entry, false) },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            ScheduleGlyph("meal", PaideuoMint, Modifier.size(24.dp))
            Column(Modifier.weight(1f)) {
                Text(entry.food.title, style = MaterialTheme.typography.titleMedium)
                val description = listOfNotNull(
                    mealLabel, mealTime(entry.consumedAt, entry.timezone), "${nutritionNumber(entry.quantity.toBigDecimal())} servings",
                    "Canceled".takeIf { entry.canceled },
                )
                Text(description.joinToString(" · "), color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall)
            }
            calories?.let { Text("${nutritionNumber(it)} kcal", color = PaideuoMint) }
        }
        if (entry.kind == MealKind.Planned && !entry.canceled) {
            TextButton(onClick = { onEntry(entry, true) }) {
                Text(if (logged) "Log another portion" else "Log eaten")
            }
        }
    }
}
