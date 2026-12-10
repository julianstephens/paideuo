package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Reopen the real on-disk Room database rather than using an in-memory or fake DAO. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LogWriteLifecycleTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    @Test
    fun interruptedCheckInAndPerformanceWriteSurviveReopenWithoutCrossAccountLeakage() = runBlocking {
        val name = UUID.randomUUID().toString()
        val origin = "https://paideuo.example"
        val checkIn = """{"energy":4,"soreness":2}"""
        val observation = """{"definition":{"id":"protocol"},"write":{"operationId":"stable-op","values":{"reps":5}}}"""
        try {
            Room.databaseBuilder(context, ScheduleDatabase::class.java, name).build().useDatabase { db ->
                val journal = LogWriteJournal(db.logWrites(), origin)
                val first = journal.stage("owner", "checkin", "2026-12-09", checkIn)
                val second = journal.stage("owner", "performance", "stable-op", observation)
                journal.failure(first, WriteState.Pending, "Offline")
                journal.failure(second, WriteState.Rejected, "Invalid data")
            }
            Room.databaseBuilder(context, ScheduleDatabase::class.java, name).build().useDatabase { db ->
                val journal = LogWriteJournal(db.logWrites(), origin)
                val check = checkNotNull(journal.read("owner", "checkin", "2026-12-09"))
                val performance = journal.measurements("owner").single()
                assertEquals(checkIn, check.payload)
                assertEquals(WriteState.Pending.name, check.state)
                assertEquals(observation, performance.payload)
                assertEquals(WriteState.Rejected.name, performance.state)
                assertNull(journal.read("other", "checkin", "2026-12-09"))
                assertTrue(journal.measurements("other").isEmpty())
                assertNull(LogWriteJournal(db.logWrites(), "https://different.example")
                    .read("owner", "checkin", "2026-12-09"))
                val retry = journal.stage("owner", "checkin", "2026-12-09", checkIn)
                assertEquals(check.createdAtMs, retry.createdAtMs)
                assertTrue(runCatching {
                    journal.stage("owner", "checkin", "2026-12-09", """{"energy":5}""")
                }.isFailure)
                journal.acknowledged(retry)
            }
            Room.databaseBuilder(context, ScheduleDatabase::class.java, name).build().useDatabase { db ->
                val journal = LogWriteJournal(db.logWrites(), origin)
                assertNull(journal.read("owner", "checkin", "2026-12-09"))
                assertEquals(observation, journal.measurements("owner").single().payload)
            }
        } finally {
            context.deleteDatabase(name)
        }
    }
}
