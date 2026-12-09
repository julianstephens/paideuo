package cloud.cyborgdev.paideuo

import androidx.lifecycle.SavedStateHandle
import java.time.LocalDate
import java.util.UUID

internal data class TrainSession(val navigationId: String, val date: LocalDate)

internal class TrainSavedState(private val handle: SavedStateHandle) {
    fun start(account: ExecutionAccount, restore: Boolean, today: LocalDate = LocalDate.now()): TrainSession {
        val saved = handle.get<ArrayList<String>>(STATE)
            ?.takeIf { restore && it.size == 4 && it[0] == account.origin && it[1] == account.ownerId }
        val session = if (saved == null) {
            TrainSession(UUID.randomUUID().toString(), today)
        } else {
            val date = runCatching { LocalDate.parse(saved[3]) }.getOrDefault(today)
            TrainSession(saved[2], date)
        }
        handle[STATE] = arrayListOf(account.origin, account.ownerId, session.navigationId, session.date.toString())
        return session
    }

    fun selectDate(date: LocalDate) {
        val saved = checkNotNull(handle.get<ArrayList<String>>(STATE))
        handle[STATE] = arrayListOf(saved[0], saved[1], saved[2], date.toString())
    }

    fun clear() {
        handle.remove<ArrayList<String>>(STATE)
    }

    private companion object {
        const val STATE = "train-session"
    }
}
