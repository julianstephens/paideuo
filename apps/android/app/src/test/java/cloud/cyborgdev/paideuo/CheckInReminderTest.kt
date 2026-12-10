package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class CheckInReminderTest {
    @Test
    fun scheduleTargetsTheSelectedLocalTimeTodayOrTomorrow() {
        val zone = ZoneId.of("America/New_York")
        val now = ZonedDateTime.of(2026, 12, 9, 12, 30, 0, 0, zone)
        assertEquals(
            ZonedDateTime.of(2026, 12, 9, 20, 0, 0, 0, zone),
            nextCheckInReminder(now, 20, 0),
        )
        assertEquals(
            ZonedDateTime.of(2026, 12, 10, 9, 0, 0, 0, zone),
            nextCheckInReminder(now, 9, 0),
        )
        assertEquals(
            ZonedDateTime.of(2026, 12, 10, 12, 30, 0, 0, zone),
            nextCheckInReminder(now, 12, 30),
        )
    }

    @Test
    fun schedulingUsesLocalClockAcrossDst() {
        val zone = ZoneId.of("America/New_York")
        val beforeSpring = ZonedDateTime.of(2027, 3, 13, 21, 0, 0, 0, zone)
        val afterSpring = nextCheckInReminder(beforeSpring, 20, 0)
        assertEquals(20, afterSpring.hour)
        assertEquals(14, afterSpring.dayOfMonth)
        val beforeFall = ZonedDateTime.of(2027, 11, 6, 21, 0, 0, 0, zone)
        val afterFall = nextCheckInReminder(beforeFall, 20, 0)
        assertEquals(20, afterFall.hour)
        assertEquals(7, afterFall.dayOfMonth)
    }

    @Test
    fun reminderPreferencesAreScopedByAccountAndCannotDisableOtherAccounts() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val userA = "test-account-a"
        val userB = "test-account-b"
        try {
            CheckInReminders.save(context, userA, CheckInReminderConfig(false, 8, 15))
            CheckInReminders.save(context, userB, CheckInReminderConfig(false, 21, 45))
            assertEquals(CheckInReminderConfig(false, 8, 15), CheckInReminders.config(context, userA))
            assertEquals(CheckInReminderConfig(false, 21, 45), CheckInReminders.config(context, userB))
            CheckInReminders.save(context, userA, CheckInReminderConfig(false, 10, 30))
            assertEquals(CheckInReminderConfig(false, 21, 45), CheckInReminders.config(context, userB))
        } finally {
            CheckInReminders.deactivate(context)
        }
    }

    @Test
    fun invalidTimeIsRejected() {
        assertThrows(IllegalArgumentException::class.java) { CheckInReminderConfig(true, 24, 0) }
        assertThrows(IllegalArgumentException::class.java) { CheckInReminderConfig(true, 12, 60) }
    }
}
