package cloud.cyborgdev.paideuo

import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.Query
import androidx.room.RoomDatabase
import androidx.room.Transaction
import androidx.room.TypeConverters
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import cloud.cyborgdev.paideuo.contracts.models.CalendarSession
import kotlinx.serialization.json.decodeFromJsonElement

@Entity(primaryKeys = ["origin", "ownerId", "date", "sessionId"])
data class CachedWorkout(
    val origin: String,
    val ownerId: String,
    val date: String,
    val sessionId: String,
    val position: Int,
    val title: String,
    val status: String,
    val durationMin: Long?,
    val durationMax: Long?,
    val description: String,
    val notes: String,
    val prescriptionJson: String? = null,
    val revision: String? = null,
    val timezone: String? = null,
)

data class ScheduleDay(val origin: String, val ownerId: String, val date: String)

@Dao
abstract class WorkoutDao {
    @Query("SELECT * FROM CachedWorkout WHERE origin = :origin AND ownerId = :owner AND date = :date ORDER BY position")
    abstract suspend fun readDay(origin: String, owner: String, date: String): List<CachedWorkout>

    @Query("SELECT * FROM CachedWorkout WHERE origin = :origin AND ownerId = :owner AND date = :date AND sessionId = :id")
    abstract fun observeWorkout(origin: String, owner: String, date: String, id: String): kotlinx.coroutines.flow.Flow<CachedWorkout?>

    @Query("DELETE FROM CachedWorkout WHERE origin = :origin AND ownerId = :owner AND date = :date")
    protected abstract suspend fun deleteDay(origin: String, owner: String, date: String)

    @Insert
    protected abstract suspend fun insert(workouts: List<CachedWorkout>)

    @Transaction
    open suspend fun replaceDay(day: ScheduleDay, workouts: List<CachedWorkout>) {
        deleteDay(day.origin, day.ownerId, day.date)
        insert(workouts)
    }

    @Query("DELETE FROM CachedWorkout WHERE origin = :origin AND ownerId = :owner")
    abstract suspend fun clearAccount(origin: String, owner: String)
}

val SCHEDULE_MIGRATION_1_2 = object : Migration(1, 2) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE CachedWorkout ADD COLUMN prescriptionJson TEXT")
        db.execSQL("ALTER TABLE CachedWorkout ADD COLUMN revision TEXT")
        for (statement in executionSchema) db.execSQL(statement)
    }
}

val SCHEDULE_MIGRATION_2_3 = object : Migration(2, 3) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE TimerSection ADD COLUMN workoutElapsedAtStartMs INTEGER")
        db.execSQL("""
            UPDATE TimerSection SET workoutElapsedAtStartMs = (
                SELECT elapsedMs + MAX(0, TimerSection.startedAtMs - activeWallMs)
                FROM WorkoutExecution WHERE WorkoutExecution.id = TimerSection.executionId
            ) WHERE stoppedAtMs IS NULL
        """.trimIndent())
    }
}

val SCHEDULE_MIGRATION_3_4 = object : Migration(3, 4) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE WorkoutExecution ADD COLUMN progressJson TEXT")
        db.execSQL("ALTER TABLE TimerSection ADD COLUMN closedElapsedMs INTEGER")
        db.execSQL("ALTER TABLE TimerSection ADD COLUMN position INTEGER")
    }
}

val SCHEDULE_MIGRATION_4_5 = object : Migration(4, 5) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE CachedWorkout ADD COLUMN timezone TEXT")
    }
}

@Database(
    entities = [CachedWorkout::class, WorkoutExecution::class, TimerSection::class, PendingMeasurement::class],
    version = 5,
)
@TypeConverters(ExecutionConverters::class)
abstract class ScheduleDatabase : RoomDatabase() {
    abstract fun workouts(): WorkoutDao
    abstract fun executions(): ExecutionDao
}

class ScheduleRepository(private val api: PaideuoApi, private val dao: WorkoutDao) {
    suspend fun refresh(day: ScheduleDay, token: String): List<CachedWorkout> {
        val workouts = api.schedule(token, day.date, day.date)
            .map { apiJson.decodeFromJsonElement<CalendarSession>(it) to it }
            .filter { (session, _) -> session.scheduledDate == day.date }
            .mapIndexed { position, (session, payload) ->
                val prescription = session.prescription
                CachedWorkout(
                    day.origin, day.ownerId, day.date, session.id, position, prescription.title,
                    session.status.value, prescription.plannedDurationMin, prescription.plannedDurationMax,
                    prescription.description, prescription.notes,
                    payload.getValue("prescription").toString(), session.revision, session.timezone,
                )
            }
        dao.replaceDay(day, workouts)
        return workouts
    }

    fun observe(day: ScheduleDay, id: String) = dao.observeWorkout(day.origin, day.ownerId, day.date, id)

    suspend fun cached(day: ScheduleDay) = dao.readDay(day.origin, day.ownerId, day.date)

    suspend fun clearAccount(origin: String, ownerId: String) = dao.clearAccount(origin, ownerId)
}
