package cloud.cyborgdev.paideuo

import android.Manifest
import android.app.AlarmManager
import android.app.TimePickerDialog
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import java.time.LocalTime
import java.time.format.DateTimeFormatter

@Composable
internal fun PaideuoSettingsScreen(ownerId: String, onPublishedPlans: (() -> Unit)? = null, onBack: () -> Unit) {
    val context = LocalContext.current
    val workoutPrefs = context.getSharedPreferences(WORKOUT_SETTINGS, android.content.Context.MODE_PRIVATE)
    var sound by remember(ownerId) { mutableStateOf(workoutPrefs.getBoolean("$ownerId:cue-sound", true)) }
    var vibration by remember(ownerId) { mutableStateOf(workoutPrefs.getBoolean("$ownerId:cue-vibration", true)) }
    var config by remember(ownerId) { mutableStateOf(CheckInReminders.config(context, ownerId)) }
    var permissionGranted by remember {
        mutableStateOf(Build.VERSION.SDK_INT < 33 ||
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED)
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        permissionGranted = it
    }
    fun change(next: CheckInReminderConfig) {
        config = next
        CheckInReminders.save(context, ownerId, next)
    }
    val alarmManager = context.getSystemService(AlarmManager::class.java)
    val exact = Build.VERSION.SDK_INT < 31 || alarmManager.canScheduleExactAlarms()
    val formatted = LocalTime.of(config.hour, config.minute)
        .format(DateTimeFormatter.ofPattern("h:mm a"))

    PaideuoScreen(header = { PaideuoHeader("Today", onBack) }) {
        PaideuoTitle("Settings", "TRAIN", "Customize your daily training experience")
        PaideuoPanel {
            Text("Workout alerts", style = MaterialTheme.typography.titleLarge)
            Text("Choose how interval, rest and measurement cues alert you. The active workout notification is required for Android background timing; you can hide its channel in system settings.")
            androidx.compose.foundation.layout.Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                Text("Cue sound", modifier = Modifier.weight(1f))
                Switch(checked = sound, onCheckedChange = {
                    sound = it
                    workoutPrefs.edit().putBoolean("$ownerId:cue-sound", it).apply()
                })
            }
            androidx.compose.foundation.layout.Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                Text("Cue vibration", modifier = Modifier.weight(1f))
                Switch(checked = vibration, onCheckedChange = {
                    vibration = it
                    workoutPrefs.edit().putBoolean("$ownerId:cue-vibration", it).apply()
                })
            }
            if (!permissionGranted) {
                Text("Allow notifications to receive observation cues outside Paideuo.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                WorkoutSecondaryButton("Allow workout notifications") {
                    if (Build.VERSION.SDK_INT >= 33) permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
            }
            WorkoutSecondaryButton("Android notification settings") {
                context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                })
            }
        }
        PaideuoPanel {
            Text("Daily check-in reminder", style = MaterialTheme.typography.titleLarge)
            Text("Get a notification reminding you to complete your daily check-in.",
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            androidx.compose.foundation.layout.Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
            ) {
                Text("Enable reminder", modifier = Modifier.weight(1f))
                Switch(checked = config.enabled, onCheckedChange = { enabled ->
                    change(config.copy(enabled = enabled))
                    if (enabled && Build.VERSION.SDK_INT >= 33 && !permissionGranted) {
                        permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                    }
                })
            }
            WorkoutSecondaryButton("Reminder time · $formatted") {
                TimePickerDialog(context, { _, hour, minute ->
                    change(config.copy(hour = hour, minute = minute))
                }, config.hour, config.minute, false).show()
            }
            Text(
                if (exact) "Scheduled daily at $formatted (local device time)."
                else "Scheduled around $formatted. Android may delay delivery to save battery.",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (config.enabled && !permissionGranted) {
                Text("Notifications are disabled. Allow notifications for Paideuo to receive reminders.",
                    color = MaterialTheme.colorScheme.error)
                WorkoutSecondaryButton("Request notification permission") {
                    if (Build.VERSION.SDK_INT >= 33)
                        permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
                WorkoutSecondaryButton("Open notification settings") {
                    context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    })
                }
            }
        }
        if (onPublishedPlans != null) {
            PaideuoPanel {
                Text("Published V2 plans", style = MaterialTheme.typography.titleLarge)
                Text("Review published prescriptions without changing your training calendar.")
                WorkoutSecondaryButton("View published plans") { onPublishedPlans() }
            }
        }
        PaideuoPanel {
            Text("About reminders", style = MaterialTheme.typography.titleMedium)
            Text("This preference is saved on this device for your account. It follows your device's local time, including timezone changes. A reminder opens the Check-in screen; it does not submit a check-in automatically.",
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

