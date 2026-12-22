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
import cloud.cyborgdev.paideuo.contracts.models.ComponentResult
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionComponent
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.encodeToString
import kotlinx.serialization.decodeFromString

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
    val componentResultsJson: String? = null,
    val v2BindingJson: String? = null,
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

val SCHEDULE_MIGRATION_5_6 = object : Migration(5, 6) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE CachedWorkout ADD COLUMN componentResultsJson TEXT")
    }
}

internal fun CachedWorkout.recordedStrengthProgress(components: List<PrescriptionComponent>): WorkoutProgress? {
    val payload = componentResultsJson ?: return null
    val results = runCatching { apiJson.decodeFromString<List<ComponentResult>>(payload) }.getOrNull()
        ?.associateBy(ComponentResult::componentKey) ?: return null
    val progress = components.mapIndexedNotNull { index, component ->
        val sets = results[component.key]?.strengthSets.orEmpty()
        if (sets.isEmpty()) return@mapIndexedNotNull null
        index to ComponentProgress(status = ComponentStatus.Complete).withSets(sets.map { set ->
            SetRecord((set.setNumber - 1).toInt(), "remote:${set.setNumber}", set.recordedAt) to
                StrengthSet(set.load?.value, set.load?.unit, set.reps, set.rpe, set.notes.orEmpty())
        })
    }.toMap()
    return progress.takeIf { it.isNotEmpty() }?.let { WorkoutProgress(components = it) }
}

val SCHEDULE_MIGRATION_9_10 = object : Migration(9, 10) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE CachedWorkout ADD COLUMN v2BindingJson TEXT")
    }
}

@Database(
    entities = [
        CachedWorkout::class, WorkoutExecution::class, TimerSection::class, PendingMeasurement::class,
        PendingNutritionWrite::class, RecentMealFood::class, PendingLogWrite::class,
        V2OfflineAttempt::class, V2OfflineQueueReport::class,
    ],
    version = 10,
)
@TypeConverters(ExecutionConverters::class)
abstract class ScheduleDatabase : RoomDatabase() {
    abstract fun workouts(): WorkoutDao
    abstract fun executions(): ExecutionDao
    internal abstract fun nutrition(): NutritionDao
    internal abstract fun logWrites(): LogWriteDao
    abstract fun v2Offline(): V2OfflineDao
}

class ScheduleRepository(private val api: PaideuoApi, private val dao: WorkoutDao) {
    suspend fun refresh(day: ScheduleDay, token: String): List<CachedWorkout> {
        val publications = mutableMapOf<String, Pair<V2RuntimeAccess, V2PublishedExecutionEnvelope>>()
        val workouts = api.schedule(token, day.date, day.date)
            .map { apiJson.decodeFromJsonElement<CalendarSession>(it) to it }
            .filter { (session, _) -> session.scheduledDate == day.date }
            .mapIndexed { position, (session, payload) ->
                val prescription = session.prescription
                val binding = if (session.id.startsWith("v2-runtime:") && session.status.value == "planned") {
                    val revision = checkNotNull(session.revision).split(":")
                    require(revision.size == 3 && revision[0] == "v2-runtime" && revision[1] == session.programId)
                    val programId = revision[1]
                    val (access, envelope) = publications.getOrPut(programId) {
                        val authority = api.v2RuntimeAccess(token, programId)
                        val inventory = api.v2PublishedExecutions(token, programId)
                        inspectV2PublishedPlan(programId, inventory, emptyList())
                        authority to inventory
                    }
                    authorizedV2Binding(access, envelope, programId, session.id.removePrefix("v2-runtime:"), day.date, revision[2])
                } else null
                CachedWorkout(
                    day.origin, day.ownerId, day.date, session.id, position, prescription.title,
                    session.status.value, prescription.plannedDurationMin, prescription.plannedDurationMax,
                    prescription.description, prescription.notes,
                    payload.getValue("prescription").toString(), session.revision, session.timezone,
                    payload["componentResults"]?.toString()?.takeIf {
                        session.componentResults.any { result -> !result.strengthSets.isNullOrEmpty() }
                    },
                    binding?.let { apiJson.encodeToString(it) },
                )
            }
        dao.replaceDay(day, workouts)
        return workouts
    }

    // Preview is intentionally read-only: a calendar row does not grant execution authority.
    internal suspend fun upcoming(day: ScheduleDay, token: String?): List<ScheduleEntry> {
        val start = java.time.LocalDate.parse(day.date).plusDays(1)
        val end = start.plusDays(5)
        val entries = if (token != null) {
            api.schedule(token, start.toString(), end.toString()).map {
                apiJson.decodeFromJsonElement<CalendarSession>(it)
            }.filter { it.scheduledDate in start.toString()..end.toString() }
                .map { session ->
                    val p = session.prescription
                    ScheduleEntry(session.id, session.scheduledDate, p.title, p.sessionType.value,
                        workoutDuration(p.plannedDurationMin, p.plannedDurationMax), session.status.value.titleLabel())
                }
        } else {
            (0L..5L).flatMap { offset ->
                cached(day.copy(date = start.plusDays(offset).toString())).map {
                    ScheduleEntry(it.sessionId, it.date, it.title, it.prescriptionOrNull()?.sessionType?.value,
                        workoutDuration(it.durationMin, it.durationMax), it.status.titleLabel())
                }
            }
        }
        return entries.filter { it.status in setOf("Planned", "Rest") }.sortedBy { it.date }
    }

    fun observe(day: ScheduleDay, id: String) = dao.observeWorkout(day.origin, day.ownerId, day.date, id)

    suspend fun cached(day: ScheduleDay) = dao.readDay(day.origin, day.ownerId, day.date)

    suspend fun clearAccount(origin: String, ownerId: String) = dao.clearAccount(origin, ownerId)
}
