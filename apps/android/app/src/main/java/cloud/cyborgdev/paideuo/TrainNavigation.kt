package cloud.cyborgdev.paideuo

import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import androidx.navigation.NavGraph.Companion.findStartDestination
import java.time.LocalDate

internal enum class TrainTab(val route: String, val label: String, val glyph: String) {
    Today("today", "Schedule", "calendar"),
    Meals("meals", "Meals", "meal"),
    CheckIn("check-in", "Check-in", "heart"),
    Measure("measure", "Measure", "measure"),
}

internal const val TRAINING_MENU_ROUTE = "training-menu/{date}"
internal const val UPCOMING_ROUTE = "upcoming/{date}"
internal const val SESSION_DETAIL_ROUTE = "session-detail/{date}/{id}"
internal const val DAY_PRESCRIPTIONS_ROUTE = "day-prescriptions/{date}"
internal const val SETTINGS_ROUTE = "settings"
internal const val WORKOUT_ROUTE = "workout/{date}/{id}?resume={resume}"
internal const val MEAL_FORM_ROUTE = "meal-entry/{date}/{action}/{kind}?id={id}"
internal const val MEAL_FORM_INITIAL_MEAL = "initial-meal"
internal const val RECOVERY_ROUTE = "recovery/{date}/{id}"
internal const val SHOW_WORKOUT_EXECUTION = "show-workout-execution"

internal fun showsTrainNavigation(route: String?): Boolean =
    route !in setOf(WORKOUT_ROUTE, MEAL_FORM_ROUTE, SETTINGS_ROUTE)

internal fun NavController.selectTrainTab(tab: TrainTab) {
    val route = currentDestination?.route
    if (route == tab.route) return
    if (tab == TrainTab.Today && route in setOf(RECOVERY_ROUTE, TRAINING_MENU_ROUTE, SESSION_DETAIL_ROUTE, DAY_PRESCRIPTIONS_ROUTE, UPCOMING_ROUTE) &&
        popBackStack(tab.route, false)) return
    navigate(tab.route) {
        popUpTo(graph.findStartDestination().id) { saveState = true }
        launchSingleTop = true
        restoreState = true
    }
}

internal fun NavController.openTrainingMenu(date: String) {
    navigate("training-menu/${Uri.encode(date)}") { launchSingleTop = true }
}

internal fun NavController.openUpcoming(date: String) {
    navigate("upcoming/${Uri.encode(date)}") { launchSingleTop = true }
}

internal fun NavController.openSessionDetail(date: String, id: String) {
    navigate("session-detail/${Uri.encode(date)}/${Uri.encode(id)}") { launchSingleTop = true }
}

internal fun NavController.openDayPrescriptions(date: String) {
    navigate("day-prescriptions/${Uri.encode(date)}") { launchSingleTop = true }
}

internal fun NavController.openTrainWorkout(date: String, id: String, resume: Boolean) {
    val entry = currentBackStackEntry
    if (entry?.destination?.route == WORKOUT_ROUTE) {
        if (entry.arguments?.getString("id") == id && entry.arguments?.getString("date") == date) {
            if (resume) entry.savedStateHandle[SHOW_WORKOUT_EXECUTION] = true
            return
        }
        popBackStack()
    }
    navigate("workout/${Uri.encode(date)}/${Uri.encode(id)}?resume=$resume") { launchSingleTop = true }
}

internal fun NavController.openMealForm(
    date: LocalDate,
    action: MealFormAction,
    kind: MealKind,
    id: String? = null,
    meal: String? = null,
) {
    val query = id?.let { "?id=${Uri.encode(it)}" }.orEmpty()
    navigate("meal-entry/$date/${action.name}/${kind.name}$query") { launchSingleTop = true }
    if (meal != null) currentBackStackEntry?.savedStateHandle?.set(MEAL_FORM_INITIAL_MEAL, meal)
}

@Composable
internal fun TrainNavigationBar(selected: TrainTab, onSelect: (TrainTab) -> Unit) {
    Surface(color = MaterialTheme.colorScheme.background) {
        Column {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(
                Modifier.fillMaxWidth()
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom))
                    .padding(horizontal = 12.dp)
                    .selectableGroup(),
                horizontalArrangement = Arrangement.SpaceEvenly,
            ) {
                TrainTab.entries.forEach { tab ->
                    val active = tab == selected
                    val tint = if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
                    Column(
                        Modifier.weight(1f).heightIn(min = 56.dp)
                            .selectable(selected = active, onClick = { onSelect(tab) }, role = Role.Tab)
                            .padding(horizontal = 4.dp, vertical = 6.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
                    ) {
                        Surface(
                            shape = MaterialTheme.shapes.small,
                            color = if (active) MaterialTheme.colorScheme.primaryContainer
                                else MaterialTheme.colorScheme.background,
                        ) {
                            ScheduleGlyph(tab.glyph, tint, Modifier.padding(horizontal = 15.dp, vertical = 4.dp).size(20.dp))
                        }
                        Text(tab.label, color = tint, style = MaterialTheme.typography.labelSmall, textAlign = TextAlign.Center)
                    }
                }
            }
        }
    }
}
