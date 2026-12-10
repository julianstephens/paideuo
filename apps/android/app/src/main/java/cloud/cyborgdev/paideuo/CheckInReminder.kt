package cloud.cyborgdev.paideuo

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

internal const val OPEN_DAILY_CHECK_IN = "cloud.cyborgdev.paideuo.OPEN_DAILY_CHECK_IN"
private const val REMINDER_ACTION = "cloud.cyborgdev.paideuo.DAILY_CHECK_IN_REMINDER"
private const val REMINDER_PREFS = "check-in-reminder"
private const val ACTIVE_OWNER = "active-owner"
private const val ENABLED = "enabled"
private const val HOUR = "hour"
private const val MINUTE = "minute"
private const val CHANNEL_ID = "daily-check-in"
private const val NOTIFICATION_ID = 4018
private const val ALARM_ID = 4018

internal data class CheckInReminderConfig(
    val enabled: Boolean = false,
    val hour: Int = 20,
    val minute: Int = 0,
) {
    init {
        require(hour in 0..23 && minute in 0..59)
    }
}

internal fun nextCheckInReminder(now: ZonedDateTime, hour: Int, minute: Int): ZonedDateTime {
    require(hour in 0..23 && minute in 0..59)
    var next = now.toLocalDate().atTime(hour, minute)
        .atZone(now.zone)
    if (!next.isAfter(now)) next = now.toLocalDate().plusDays(1)
        .atTime(hour, minute).atZone(now.zone)
    return next
}

/**
 * Device-local, owner-scoped notification settings. Only the active account can trigger the
 * scheduled notification; no health values, account names or auth tokens appear in alarms.
 * A one-shot alarm is always recomputed in local time after firing, boot or timezone change.
 */
internal object CheckInReminders {
    private fun prefs(context: Context) =
        context.getSharedPreferences(REMINDER_PREFS, Context.MODE_PRIVATE)
    private fun field(owner: String, name: String) = "$owner:$name"

    fun config(context: Context, owner: String): CheckInReminderConfig {
        val p = prefs(context)
        return CheckInReminderConfig(
            enabled = p.getBoolean(field(owner, ENABLED), false),
            hour = p.getInt(field(owner, HOUR), 20).coerceIn(0, 23),
            minute = p.getInt(field(owner, MINUTE), 0).coerceIn(0, 59),
        )
    }

    fun save(context: Context, owner: String, config: CheckInReminderConfig) {
        prefs(context).edit().apply {
            putBoolean(field(owner, ENABLED), config.enabled)
            putInt(field(owner, HOUR), config.hour)
            putInt(field(owner, MINUTE), config.minute)
        }.apply()
        activate(context, owner)
    }

    fun activate(context: Context, owner: String) {
        prefs(context).edit().putString(ACTIVE_OWNER, owner).apply()
        reschedule(context)
    }

    fun deactivate(context: Context) {
        prefs(context).edit().remove(ACTIVE_OWNER).apply()
        cancel(context)
        context.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION_ID)
    }

    fun reschedule(context: Context) {
        cancel(context)
        val owner = prefs(context).getString(ACTIVE_OWNER, null) ?: return
        val settings = config(context, owner)
        if (!settings.enabled) return
        val manager = context.getSystemService(AlarmManager::class.java)
        val now = ZonedDateTime.now()
        val target = nextCheckInReminder(now, settings.hour, settings.minute)
        val alarm = alarmIntent(context, PendingIntent.FLAG_UPDATE_CURRENT) ?: return
        val trigger = target.toInstant().toEpochMilli()
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || manager.canScheduleExactAlarms()) {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, alarm)
            } else {
                // Without special exact-alarm access Android may deliver after the selected time.
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, alarm)
            }
        } catch (_: SecurityException) {
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, alarm)
        }
    }

    private fun alarmIntent(context: Context, flags: Int): PendingIntent? =
        PendingIntent.getBroadcast(
            context, ALARM_ID,
            Intent(context, CheckInReminderReceiver::class.java).setAction(REMINDER_ACTION),
            flags or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun cancel(context: Context) {
        alarmIntent(context, PendingIntent.FLAG_NO_CREATE)?.let {
            context.getSystemService(AlarmManager::class.java).cancel(it)
            it.cancel()
        }
    }

    internal fun deliver(context: Context) {
        val owner = prefs(context).getString(ACTIVE_OWNER, null) ?: return
        if (!config(context, owner).enabled) return
        // Schedule the next local day regardless of whether notifications are permitted.
        reschedule(context)
        if (Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(
            CHANNEL_ID, "Daily check-in", NotificationManager.IMPORTANCE_DEFAULT,
        ))
        val open = PendingIntent.getActivity(
            context, ALARM_ID,
            Intent(context, MainActivity::class.java)
                .setAction(OPEN_DAILY_CHECK_IN)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        manager.notify(NOTIFICATION_ID, Notification.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_heart)
            .setContentTitle("Time for your daily check-in")
            .setContentText("Open Paideuo to record today's check-in.")
            .setContentIntent(open)
            .setAutoCancel(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .build())
    }
}

class CheckInReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == REMINDER_ACTION) CheckInReminders.deliver(context)
        else if (intent.action in setOf(Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_MY_PACKAGE_REPLACED)) CheckInReminders.reschedule(context)
    }
}
