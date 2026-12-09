package cloud.cyborgdev.paideuo

import androidx.lifecycle.SavedStateHandle
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class TrainSavedStateTest {
    private val today = LocalDate.of(2026, 12, 9)
    private val account = ExecutionAccount("https://paideuo.example", "owner")

    @Test
    fun restoresDateAndNavigationOnlyForTheSameAccountAndTask() {
        val handle = SavedStateHandle()
        val state = TrainSavedState(handle)
        val fresh = state.start(account, restore = false, today)
        val selected = today.minusDays(2)
        state.selectDate(selected)

        val restored = TrainSavedState(handle).start(account, restore = true, today)
        assertEquals(fresh.copy(date = selected), restored)

        val other = state.start(account.copy(ownerId = "other"), restore = true, today)
        assertEquals(today, other.date)
        assertNotEquals(restored.navigationId, other.navigationId)

        val freshTask = TrainSavedState(SavedStateHandle()).start(account, restore = true, today)
        assertEquals(today, freshTask.date)
        assertNotEquals(restored.navigationId, freshTask.navigationId)
    }

    @Test
    fun signOutAndAFreshSignInBothResetTheDateAndNavigation() {
        val state = TrainSavedState(SavedStateHandle())
        val fresh = state.start(account, restore = false, today)
        state.selectDate(today.minusDays(1))
        val newlySignedIn = state.start(account, restore = false, today)
        assertEquals(today, newlySignedIn.date)
        assertNotEquals(fresh.navigationId, newlySignedIn.navigationId)

        state.selectDate(today.plusDays(3))
        state.clear()
        val afterSignOut = state.start(account, restore = true, today)
        assertEquals(today, afterSignOut.date)
        assertNotEquals(newlySignedIn.navigationId, afterSignOut.navigationId)
    }
}
