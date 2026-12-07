package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ScheduleDatabaseTest {
    @Test
    fun replacesDaysAndIsolatesOwnersAndOrigins() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val database = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            val dao = database.workouts()
            val day = ScheduleDay("https://paideuo.example", "owner-a", "2026-12-07")
            val otherOwner = day.copy(ownerId = "owner-b")
            val otherOrigin = day.copy(origin = "https://staging.example")
            val tomorrow = day.copy(date = "2026-12-08")
            for (scope in listOf(day, otherOwner, otherOrigin, tomorrow)) {
                dao.replaceDay(scope, listOf(row(scope, "first")))
            }
            dao.replaceDay(day, listOf(row(day, "second")))
            assertEquals(listOf("second"), dao.readDay(day.origin, day.ownerId, day.date).map { it.sessionId })
            dao.replaceDay(day, emptyList())
            assertTrue(dao.readDay(day.origin, day.ownerId, day.date).isEmpty())
            assertEquals(1, dao.readDay(tomorrow.origin, tomorrow.ownerId, tomorrow.date).size)
            dao.clearAccount(day.origin, day.ownerId)
            assertTrue(dao.readDay(tomorrow.origin, tomorrow.ownerId, tomorrow.date).isEmpty())
            assertEquals(1, dao.readDay(otherOwner.origin, otherOwner.ownerId, otherOwner.date).size)
            assertEquals(1, dao.readDay(otherOrigin.origin, otherOrigin.ownerId, otherOrigin.date).size)
        } finally {
            database.close()
        }
    }

    private fun row(day: ScheduleDay, id: String) = CachedWorkout(
        day.origin, day.ownerId, day.date, id, 0, "Workout", "planned", null, null, "", "",
    )
}
