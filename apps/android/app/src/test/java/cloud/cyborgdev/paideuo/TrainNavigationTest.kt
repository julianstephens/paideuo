package cloud.cyborgdev.paideuo

import android.content.Context
import android.os.Bundle
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ViewModelStore
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.ComposeNavigator
import androidx.navigation.compose.composable
import androidx.navigation.createGraph
import androidx.navigation.navArgument
import androidx.test.core.app.ApplicationProvider
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TrainNavigationTest {
    @Test
    fun allPrimaryTabsKeepBottomNavigationRegardlessOfScreenContent() {
        val nav = controller()
        TrainTab.entries.forEach { tab ->
            nav.selectTrainTab(tab)
            assertEquals(tab.route, nav.currentDestination?.route)
            assertTrue(showsTrainNavigation(nav.currentDestination?.route))
        }
        assertTrue(showsTrainNavigation(RECOVERY_ROUTE))
        assertTrue(showsTrainNavigation(TRAINING_MENU_ROUTE))
        listOf(WORKOUT_ROUTE, MEAL_FORM_ROUTE, SETTINGS_ROUTE).forEach { route ->
            org.junit.Assert.assertFalse(showsTrainNavigation(route))
        }
    }

    @Test
    fun switchesTabsAndRestoresTheSelectedTabAndTodayEntry() {
        val initial = controller()
        val today = checkNotNull(initial.currentBackStackEntry)
        today.savedStateHandle["list-index"] = 4
        initial.selectTrainTab(TrainTab.Meals)
        initial.currentBackStackEntry?.savedStateHandle?.set("meal-tab-state", "saved")
        initial.selectTrainTab(TrainTab.Measure)
        assertEquals(TrainTab.Measure.route, initial.currentDestination?.route)

        val recreated = controller(initial.saveState())
        assertEquals(TrainTab.Measure.route, recreated.currentDestination?.route)
        recreated.selectTrainTab(TrainTab.Meals)
        assertEquals("saved", recreated.currentBackStackEntry?.savedStateHandle?.get<String>("meal-tab-state"))
        assertTrue(recreated.popBackStack())
        assertEquals(TrainTab.Today.route, recreated.currentDestination?.route)
        assertEquals(4, recreated.currentBackStackEntry?.savedStateHandle?.get<Int>("list-index"))
    }

    @Test
    fun aWorkoutOpenedFromAnotherTabReturnsThereAndReusesTheCurrentWorkoutEntry() {
        val nav = controller()
        nav.selectTrainTab(TrainTab.CheckIn)
        nav.openTrainWorkout("2026-12-09", "session/with+slash", resume = false)
        val overview = checkNotNull(nav.currentBackStackEntry)
        assertEquals(WORKOUT_ROUTE, overview.destination.route)
        assertEquals("session/with+slash", overview.arguments?.getString("id"))

        nav.openTrainWorkout("2026-12-09", "session/with+slash", resume = true)
        assertSame(overview, nav.currentBackStackEntry)
        assertEquals(true, overview.savedStateHandle.get<Boolean>(SHOW_WORKOUT_EXECUTION))

        nav.openTrainWorkout("2026-12-08", "different", resume = true)
        assertEquals(true, nav.currentBackStackEntry?.arguments?.getBoolean("resume"))
        val recreated = controller(nav.saveState())
        assertEquals("different", recreated.currentBackStackEntry?.arguments?.getString("id"))
        assertTrue(recreated.popBackStack())
        assertEquals(TrainTab.CheckIn.route, recreated.currentDestination?.route)
    }

    @Test
    fun recoveryNavigationReturnsToTodayAndSurvivesRestoration() {
        val nav = controller()
        nav.navigate("recovery/2026-12-09/rest-session")
        assertEquals(RECOVERY_ROUTE, nav.currentDestination?.route)
        val restored = controller(nav.saveState())
        assertEquals(RECOVERY_ROUTE, restored.currentDestination?.route)
        restored.selectTrainTab(TrainTab.Today)
        assertEquals(TrainTab.Today.route, restored.currentDestination?.route)
        assertTrue(restored.currentBackStackEntry?.destination?.route != RECOVERY_ROUTE)
    }

    @Test
    fun mealFormsRestoreTheirDateAndReturnToTheOriginatingTab() {
        val date = LocalDate.parse("2026-12-09")
        val nav = controller()
        nav.openMealForm(date, MealFormAction.Add, MealKind.Logged)
        assertEquals(MEAL_FORM_ROUTE, nav.currentDestination?.route)
        assertEquals(date.toString(), nav.currentBackStackEntry?.arguments?.getString("date"))
        assertTrue(nav.popBackStack())
        assertEquals(TrainTab.Today.route, nav.currentDestination?.route)

        nav.selectTrainTab(TrainTab.Meals)
        nav.openMealForm(date, MealFormAction.Eat, MealKind.Planned, "planned")
        val recreated = controller(nav.saveState())
        assertEquals("planned", recreated.currentBackStackEntry?.arguments?.getString("id"))
        assertEquals("Eat", recreated.currentBackStackEntry?.arguments?.getString("action"))
        assertTrue(recreated.popBackStack())
        assertEquals(TrainTab.Meals.route, recreated.currentDestination?.route)
    }

    @Test
    fun mealShortcutRestoresTheSelectedMealAndDay() {
        val nav = controller()
        val date = LocalDate.parse("2026-12-08")
        nav.selectTrainTab(TrainTab.Meals)
        nav.openMealForm(date, MealFormAction.Add, MealKind.Logged, meal = "Lunch")

        val restored = controller(nav.saveState())
        val args = restored.currentBackStackEntry?.arguments
        assertEquals(date.toString(), args?.getString("date"))
        assertEquals("Lunch", restored.currentBackStackEntry?.savedStateHandle?.get<String>(MEAL_FORM_INITIAL_MEAL))
        assertEquals(MealKind.Logged.name, args?.getString("kind"))
        assertTrue(restored.popBackStack())
        assertEquals(TrainTab.Meals.route, restored.currentDestination?.route)
    }

    @Test
    fun trainingMenuRestoresItsIdentityAndExecutionReturnsToMenu() {
        val nav = controller()
        val date = "2026-12-09"
        val id = "v2-runtime:session/with+slash"
        nav.openTrainingMenu(date)
        assertEquals(TRAINING_MENU_ROUTE, nav.currentDestination?.route)
        assertEquals(date, nav.currentBackStackEntry?.arguments?.getString("date"))
        nav.openDayPrescriptions(date)
        assertEquals(DAY_PRESCRIPTIONS_ROUTE, nav.currentDestination?.route)
        assertTrue(nav.popBackStack())
        nav.openSessionDetail(date, id)
        assertEquals(id, nav.currentBackStackEntry?.arguments?.getString("id"))
        nav.openTrainWorkout(date, id, resume = true)
        val restored = controller(nav.saveState())
        assertTrue(restored.popBackStack(TRAINING_MENU_ROUTE, false))
        assertEquals(date, restored.currentBackStackEntry?.arguments?.getString("date"))
        assertEquals(null, restored.currentBackStackEntry?.arguments?.getString("id"))
        restored.selectTrainTab(TrainTab.Today)
        assertEquals(TrainTab.Today.route, restored.currentDestination?.route)
    }

    private fun controller(state: Bundle? = null): NavHostController {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val lifecycleOwner = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry(this).apply { currentState = Lifecycle.State.RESUMED }
        }
        return NavHostController(context).apply {
            setLifecycleOwner(lifecycleOwner)
            setViewModelStore(ViewModelStore())
            navigatorProvider.addNavigator(ComposeNavigator())
            restoreState(state)
            graph = createGraph(startDestination = TrainTab.Today.route) {
                TrainTab.entries.forEach { composable(it.route) {} }
                composable(MEAL_FORM_ROUTE, arguments = listOf(navArgument("id") {
                    type = NavType.StringType
                    nullable = true
                    defaultValue = null
                })) {}
                composable(RECOVERY_ROUTE) {}
                composable(TRAINING_MENU_ROUTE) {}
                composable(SESSION_DETAIL_ROUTE) {}
                composable(DAY_PRESCRIPTIONS_ROUTE) {}
                composable(WORKOUT_ROUTE, arguments = listOf(navArgument("resume") {
                    type = NavType.BoolType
                    defaultValue = false
                })) {}
            }
        }
    }
}
