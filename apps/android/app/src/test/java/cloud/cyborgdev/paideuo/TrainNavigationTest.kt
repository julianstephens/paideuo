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
                composable(WORKOUT_ROUTE, arguments = listOf(navArgument("resume") {
                    type = NavType.BoolType
                    defaultValue = false
                })) {}
            }
        }
    }
}
