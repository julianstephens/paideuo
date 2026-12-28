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
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.JsonPrimitive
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

    @Query("SELECT * FROM CachedWorkout WHERE origin = :origin AND ownerId = :owner AND sessionId LIKE 'v2-runtime:%' ORDER BY date, position")
    abstract suspend fun readV2Account(origin: String, owner: String): List<CachedWorkout>

    @Query("DELETE FROM CachedWorkout WHERE origin = :origin AND ownerId = :owner AND sessionId = :id")
    abstract suspend fun deleteV2BySession(origin: String, owner: String, id: String)

    @Query("UPDATE CachedWorkout SET v2BindingJson = NULL WHERE origin = :origin AND ownerId = :owner AND sessionId = :id")
    abstract suspend fun clearV2BindingBySession(origin: String, owner: String, id: String)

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
    // Old cache entries were a bare results array. The versioned shape carries
    // explicit outcomes with the actuals without a database schema change.
    val parsed = runCatching { apiJson.parseToJsonElement(payload) }.getOrNull() ?: return null
    val resultsJson = if (parsed is JsonObject) parsed["componentResults"] else parsed
    val results = (resultsJson as? JsonArray)?.let {
        runCatching { apiJson.decodeFromJsonElement<List<ComponentResult>>(it) }.getOrNull()
    }.orEmpty().associateBy(ComponentResult::componentKey)
    val outcomes = ((parsed as? JsonObject)?.get("componentExecutions") as? JsonArray).orEmpty()
        .mapNotNull { raw ->
            val entry = raw as? JsonObject ?: return@mapNotNull null
            val key = entry.string("componentKey") ?: return@mapNotNull null
            val status = ComponentOutcomeStatus.entries.find { it.wire == entry.string("status") } ?: return@mapNotNull null
            val outcome = ComponentOutcome(status, (entry["resolvedAt"] as? JsonPrimitive)?.longOrNull, entry.string("reason"))
            outcome.takeIf { it.valid() }?.let { key to it }
        }.toMap()
    val progress = components.mapIndexedNotNull { index, component ->
        val sets = results[component.key]?.strengthSets.orEmpty()
        val outcome = outcomes[component.key]
        if (sets.isEmpty() && outcome == null) return@mapIndexedNotNull null
        index to ComponentProgress(status = outcome?.status?.legacyStatus ?: ComponentStatus.Complete,
            outcome = outcome).withSets(sets.map { set ->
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
        V2OfflineAttempt::class, V2OfflineQueueReport::class, V2DownloadAuthorityRecord::class,
    ],
    version = 11,
)
@TypeConverters(ExecutionConverters::class)
abstract class ScheduleDatabase : RoomDatabase() {
    abstract fun workouts(): WorkoutDao
    abstract fun executions(): ExecutionDao
    internal abstract fun nutrition(): NutritionDao
    internal abstract fun logWrites(): LogWriteDao
    abstract fun v2Offline(): V2OfflineDao
    internal abstract fun v2DownloadAuthority(): V2DownloadAuthorityDao
}

internal class ScheduleRepository(
    private val api: PaideuoApi,
    private val dao: WorkoutDao,
    private val downloadAuthority: V2DownloadAuthorityRepository? = null,
) {
    @Volatile private var lastConflicts = emptyList<V2CacheConflict>()

    suspend fun overview(day: ScheduleDay, token: String): ScheduleOverviewResponse {
        val end = java.time.LocalDate.parse(day.date).plusDays(6).toString()
        return api.scheduleOverview(token, day.date, end).validate(day.date, end)
    }

    // Fetch full snapshots in one bounded batch only for the selected day.
    // A verified empty overview day still reconciles and clears stale cache.
    suspend fun refresh(day: ScheduleDay, token: String, overview: ScheduleOverviewResponse? = null): List<CachedWorkout> {
        val account = ExecutionAccount(day.origin, day.ownerId)
        downloadAuthority?.retryPendingReleases(account, token)
        val publications = mutableMapOf<String, Pair<V2RuntimeAccess, V2PublishedExecutionEnvelope>>()
        require(overview == null || day.date in overview.start..overview.end)
        val rows = if (overview != null && overview.day(day.date).isEmpty()) emptyList()
            else api.schedule(token, day.date, day.date)
        val workouts = rows
            .map { apiJson.decodeFromJsonElement<CalendarSession>(it) to it }
            .filter { (session, _) -> session.scheduledDate == day.date }
            .sortedBy { (session, _) ->
                TrainingPeriod.rank(session.status.value == "rest" || session.prescription.sessionType.value == "rest",
                    session.prescription.trainingPeriod?.value, session.prescription.title)
            }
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
                val cachedBinding = binding?.takeIf {
                    downloadAuthority?.acknowledgeForRefresh(account, token, it) ?: true
                }
                CachedWorkout(
                    day.origin, day.ownerId, day.date, session.id, position, prescription.title,
                    session.status.value, prescription.plannedDurationMin, prescription.plannedDurationMax,
                    prescription.description, prescription.notes,
                    payload.getValue("prescription").toString(), session.revision, session.timezone,
                    if ((payload["componentExecutions"] as? JsonArray)?.isNotEmpty() == true) {
                        buildJsonObject {
                            payload["componentResults"]?.let { put("componentResults", it) }
                            put("componentExecutions", payload.getValue("componentExecutions"))
                        }.toString()
                    } else payload["componentResults"]?.toString()?.takeIf {
                        session.componentResults.any { result -> !result.strengthSets.isNullOrEmpty() }
                    },
                    cachedBinding?.let { apiJson.encodeToString(it) },
                )
            }
        val reconciled = if (downloadAuthority != null) {
            val result = downloadAuthority.reconcileRefresh(
                account, day, workouts, persist = true,
            )
            lastConflicts = result.conflicts
            result.workouts
        } else {
            lastConflicts = emptyList()
            workouts
        }
        if (downloadAuthority == null) dao.replaceDay(day, reconciled)
        return reconciled
    }

    // Preview is read-only and never writes Room or grants download authority.
    internal suspend fun upcoming(day: ScheduleDay, token: String?): List<ScheduleEntry> {
        if (token != null) return overview(day, token).upcoming(day.date)
        val start = java.time.LocalDate.parse(day.date).plusDays(1)
        return (0L..5L).flatMap { offset ->
            cached(day.copy(date = start.plusDays(offset).toString())).map {
                ScheduleEntry(it.sessionId, it.date, it.title, it.prescriptionOrNull()?.sessionType?.value,
                    workoutDuration(it.durationMin, it.durationMax), it.status.titleLabel(),
                    trainingPeriod = it.prescriptionOrNull()?.trainingPeriod?.value)
            }
        }.filter { it.status in setOf("Planned", "Rest") }.sortedWith(scheduleEntryOrder)
    }

    fun observe(day: ScheduleDay, id: String) = dao.observeWorkout(day.origin, day.ownerId, day.date, id)

    suspend fun cached(day: ScheduleDay) = dao.readDay(day.origin, day.ownerId, day.date)

    fun revisionConflicts(): List<V2CacheConflict> = lastConflicts

    suspend fun releaseV2Download(
        account: ExecutionAccount,
        token: String,
        programId: String,
        executionId: String,
        expected: V2RuntimeBinding,
    ): V2DownloadAuthorityRecord {
        return checkNotNull(downloadAuthority).releaseUnused(account, token, programId, executionId, expected)
    }

    suspend fun <T> startV2WithAuthority(account: ExecutionAccount, token: String?, binding: V2RuntimeBinding, start: suspend () -> T): T {
        val authority = checkNotNull(downloadAuthority) { "Download authority is unavailable." }
        if (token != null) authority.acknowledgeDownload(account, token, binding)
        return authority.withStartAuthority(account, binding, start)
    }

    suspend fun clearAccount(origin: String, ownerId: String) {
        // Authority receipts are account-scoped recovery state. Deleting them on
        // sign-out would orphan server-side protections and interrupt retries.
        dao.clearAccount(origin, ownerId)
    }
}

