package cloud.cyborgdev.paideuo

import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.Query
import androidx.room.RoomDatabase
import androidx.room.Transaction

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
)

data class ScheduleDay(val origin: String, val ownerId: String, val date: String)

@Dao
abstract class WorkoutDao {
    @Query("SELECT * FROM CachedWorkout WHERE origin = :origin AND ownerId = :owner AND date = :date ORDER BY position")
    abstract suspend fun readDay(origin: String, owner: String, date: String): List<CachedWorkout>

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

@Database(entities = [CachedWorkout::class], version = 1)
abstract class ScheduleDatabase : RoomDatabase() {
    abstract fun workouts(): WorkoutDao
}

class ScheduleRepository(private val api: PaideuoApi, private val dao: WorkoutDao) {
    suspend fun refresh(day: ScheduleDay, token: String): List<CachedWorkout> {
        val workouts = api.schedule(token, day.date, day.date)
            .filter { it.scheduledDate == day.date }
            .mapIndexed { position, session ->
                val prescription = session.prescription
                CachedWorkout(
                    day.origin, day.ownerId, day.date, session.id, position, prescription.title,
                    session.status.value, prescription.plannedDurationMin, prescription.plannedDurationMax,
                    prescription.description, prescription.notes,
                )
            }
        dao.replaceDay(day, workouts)
        return workouts
    }

    suspend fun cached(day: ScheduleDay) = dao.readDay(day.origin, day.ownerId, day.date)

    suspend fun clearAccount(origin: String, ownerId: String) = dao.clearAccount(origin, ownerId)
}
