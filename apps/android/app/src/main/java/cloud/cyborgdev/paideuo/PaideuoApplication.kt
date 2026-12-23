package cloud.cyborgdev.paideuo

import android.app.Application
import android.content.Intent
import androidx.room.Room

internal const val WORKOUT_SETTINGS = "workout-settings"
internal const val KEEP_SCREEN_AWAKE = "keep-screen-awake"

class PaideuoApplication : Application() {
    internal val database by lazy {
        Room.databaseBuilder(this, ScheduleDatabase::class.java, "schedule.db")
            .addMigrations(
                SCHEDULE_MIGRATION_1_2, SCHEDULE_MIGRATION_2_3, SCHEDULE_MIGRATION_3_4,
                SCHEDULE_MIGRATION_4_5, SCHEDULE_MIGRATION_5_6, SCHEDULE_MIGRATION_6_7, SCHEDULE_MIGRATION_7_8, SCHEDULE_MIGRATION_8_9, SCHEDULE_MIGRATION_9_10, SCHEDULE_MIGRATION_10_11,
            )
            .build()
    }
    internal val executions by lazy { ExecutionRepository(database, AndroidExecutionClock(this)) }
    internal var workoutAccount: ExecutionAccount? = null
        private set

    internal fun setWorkoutAccount(account: ExecutionAccount?) {
        if (workoutAccount != account) {
            workoutAccount = account
            stopService(Intent(this, WorkoutTimerService::class.java))
        }
    }
}
