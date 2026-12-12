package cloud.cyborgdev.paideuo

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.ToneGenerator
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

internal const val OPEN_WORKOUT_TIMER = "cloud.cyborgdev.paideuo.OPEN_WORKOUT_TIMER"
internal const val WORKOUT_EXECUTION_ID = "execution-id"
internal const val WORKOUT_OBSERVATION_ID = "observation-id"

class WorkoutTimerService : Service() {
    private val app get() = application as PaideuoApplication
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var tracking: Job? = null
    private var target: Target? = null
    private var tone: ToneGenerator? = null
    private var pauseAction: PendingIntent? = null

    private data class Target(val account: ExecutionAccount, val id: String)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val account = app.workoutAccount
        val id = intent?.getStringExtra(WORKOUT_EXECUTION_ID)
        if (intent?.action == PAUSE) {
            val generation = intent.getLongExtra(ACTIVE_GENERATION, Long.MIN_VALUE)
            if (account != null && id != null && target == Target(account, id) && generation != Long.MIN_VALUE) {
                scope.launch { app.executions.pauseFromNotification(account, id, generation) }
            } else if (target == null) {
                stopSelf(startId)
            }
            return START_NOT_STICKY
        }
        if (account == null || id == null || intent.getStringExtra(OWNER) != account.ownerId) {
            if (target == null) stopSelf(startId)
            return START_NOT_STICKY
        }
        val next = Target(account, id)
        if (target == next) return START_NOT_STICKY
        tracking?.cancel()
        clearObservation()
        target = next
        publish(next, null)
        tracking = scope.launch {
            app.executions.observeActiveTimer(account, id).collectLatest { current ->
                if (current == null || app.workoutAccount != account) {
                    stopWorkout()
                    return@collectLatest
                }
                publish(next, current.execution)
                deliverCues(next, current)
                if (app.executions.expireIfStale(account, id)) stopWorkout()
            }
        }
        return START_NOT_STICKY
    }

    @Suppress("DEPRECATION")
    private fun publish(target: Target, execution: WorkoutExecution?) {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "Active workout", NotificationManager.IMPORTANCE_LOW).apply {
                setSound(null, null)
                enableVibration(false)
                setShowBadge(false)
            },
        )
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java)
                .setAction(OPEN_WORKOUT_TIMER)
                .setData(Uri.fromParts("paideuo-workout", target.id, null))
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_clock)
            .setContentTitle("Workout in progress")
            .setContentIntent(open)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
        if (Build.VERSION.SDK_INT >= 31) {
            notification.setCategory(Notification.CATEGORY_STOPWATCH)
                .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        }
        if (execution != null) {
            val now = app.executions.now()
            notification.setWhen(now.wallMs - execution.elapsedAt(now))
                .setShowWhen(true)
                .setUsesChronometer(true)
            execution.activeMonotonicMs?.let { generation ->
                val pause = PendingIntent.getService(
                    this, 0, Intent(this, WorkoutTimerService::class.java)
                        .setAction(PAUSE)
                        .setData(Uri.fromParts("paideuo-workout", "${target.id}/$generation", null))
                        .putExtra(WORKOUT_EXECUTION_ID, target.id)
                        .putExtra(ACTIVE_GENERATION, generation),
                    PendingIntent.FLAG_IMMUTABLE,
                )
                if (pauseAction != pause) pauseAction?.cancel()
                pauseAction = pause
                notification.addAction(Notification.Action.Builder(
                    android.graphics.drawable.Icon.createWithResource(this, R.drawable.ic_pause),
                    "Pause", pause,
                ).build())
            }
        } else {
            pauseAction?.cancel()
            pauseAction = null
        }
        val built = notification.build()
        when {
            Build.VERSION.SDK_INT >= 34 ->
                startForeground(NOTIFICATION, built, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            Build.VERSION.SDK_INT >= 29 ->
                startForeground(NOTIFICATION, built, ServiceInfo.FOREGROUND_SERVICE_TYPE_NONE)
            else -> startForeground(NOTIFICATION, built)
        }
    }

    private suspend fun deliverCues(target: Target, current: ActiveWorkoutTimer) {
        val initial = app.executions.now()
        if (current.execution.isExpired(initial)) return
        val initialElapsed = current.execution.elapsedAt(initial)
        for (deadline in current.cueTimes(initial)) {
            val now = app.executions.now()
            val wait = deadline - current.execution.elapsedAt(now)
            val timeUntilExpiry = current.execution.remainingActiveMs(now)
            if (deadline <= initialElapsed || wait <= 0 || wait >= timeUntilExpiry) continue
            val lock = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Paideuo:WorkoutCue")
            lock.acquire(wait + CUE_GRACE_MS)
            try {
                delay(wait)
                val actual = app.executions.activeTimer(target.account, target.id)
                val firedAt = app.executions.now()
                if (actual == current && app.workoutAccount == target.account &&
                    !current.execution.isExpired(firedAt) &&
                    current.execution.elapsedAt(firedAt) - deadline in 0..CUE_GRACE_MS
                ) {
                    val observation = current.observationAt(deadline, firedAt)
                    if (observation != null) {
                        val saved = app.executions.measurementIds(target.account, target.id).first()
                        if (observation.eventId !in saved) publishObservation(target, observation)
                    }
                    playCue(target.account.ownerId)
                }
            } finally {
                if (lock.isHeld) lock.release()
            }
        }
        val untilExpiry = current.execution.remainingActiveMs(app.executions.now())
        if (untilExpiry > 0) delay(untilExpiry)
    }

    private fun publishObservation(target: Target, observation: MeasurementPrompt) {
        val manager = getSystemService(NotificationManager::class.java)
        if (!manager.areNotificationsEnabled()) return
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) return
        manager.createNotificationChannel(NotificationChannel(
            OBSERVATION_CHANNEL, "Workout observations", NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            // Existing account-specific cue sound/vibration is delivered separately.
            setSound(null, null)
            enableVibration(false)
            setShowBadge(false)
        })
        val open = PendingIntent.getActivity(
            this, 1, Intent(this, MainActivity::class.java)
                .setAction(OPEN_WORKOUT_TIMER)
                .setData(Uri.fromParts("paideuo-workout", target.id, null))
                .putExtra(WORKOUT_OBSERVATION_ID, observation.eventId)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val detail = listOfNotNull(observation.cue.bout?.let { "Interval $it" },
            observation.cue.minute?.let { "Minute $it" }, formatSeconds(observation.elapsedSeconds)).joinToString(" · ")
        manager.notify(OBSERVATION_NOTIFICATION, Notification.Builder(this, OBSERVATION_CHANNEL)
            .setSmallIcon(R.drawable.ic_clock)
            .setContentTitle("Log observation")
            .setContentText("${observation.componentName} · $detail")
            .setContentIntent(open)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setCategory(Notification.CATEGORY_REMINDER)
            .addExtras(android.os.Bundle().apply { putString(WORKOUT_OBSERVATION_ID, observation.eventId) })
            .setAutoCancel(true)
            .build())
    }

    private fun clearObservation() {
        getSystemService(NotificationManager::class.java).cancel(OBSERVATION_NOTIFICATION)
    }

    @Suppress("DEPRECATION")
    private fun playCue(ownerId: String) {
        val prefs = getSharedPreferences(WORKOUT_SETTINGS, Context.MODE_PRIVATE)
        val sound = prefs.getBoolean("$ownerId:cue-sound", true)
        val vibration = prefs.getBoolean("$ownerId:cue-vibration", true)
        val audio = getSystemService(AudioManager::class.java)
        if (audio.ringerMode == AudioManager.RINGER_MODE_SILENT) return
        if (sound && audio.ringerMode == AudioManager.RINGER_MODE_NORMAL) {
            runCatching {
                val generator = tone ?: ToneGenerator(AudioManager.STREAM_NOTIFICATION, 70).also { tone = it }
                generator.startTone(ToneGenerator.TONE_PROP_BEEP, 180)
            }
        }
        if (!vibration) return
        val vibrator = if (Build.VERSION.SDK_INT >= 31) {
            getSystemService(VibratorManager::class.java).defaultVibrator
        } else getSystemService(Vibrator::class.java)
        vibrator.vibrate(
            VibrationEffect.createOneShot(180, VibrationEffect.DEFAULT_AMPLITUDE),
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build(),
        )
    }

    private fun stopWorkout() {
        target = null
        clearObservation()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        scope.cancel()
        clearObservation()
        pauseAction?.cancel()
        tone?.release()
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "active-workout"
        private const val NOTIFICATION = 1
        private const val OBSERVATION_CHANNEL = "workout-observations"
        internal const val OBSERVATION_NOTIFICATION = 21
        private const val PAUSE = "pause-workout"
        private const val OWNER = "workout-owner"
        private const val ACTIVE_GENERATION = "active-generation"
        private const val CUE_GRACE_MS = 1500L

        internal fun start(context: Context, execution: WorkoutExecution) {
            context.startForegroundService(Intent(context, WorkoutTimerService::class.java)
                .putExtra(OWNER, execution.ownerId)
                .putExtra(WORKOUT_EXECUTION_ID, execution.id))
        }
    }
}
