package cloud.cyborgdev.paideuo

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.Insert
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.TypeConverter
import androidx.room.Update
import androidx.room.withTransaction
import cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot
import java.util.UUID
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

@Suppress("EnumEntryName")
enum class ExecutionState { ready, active, paused, finished, synced }

@Entity(indices = [Index("origin", "ownerId", "sessionId")])
data class WorkoutExecution(
    @PrimaryKey val id: String,
    val origin: String,
    val ownerId: String,
    val sessionId: String,
    val scheduledDate: String,
    val prescriptionJson: String,
    val revision: String,
    val state: ExecutionState = ExecutionState.ready,
    val elapsedMs: Long = 0,
    val startedAtMs: Long? = null,
    val finishedAtMs: Long? = null,
    val activeWallMs: Long? = null,
    val activeMonotonicMs: Long? = null,
    val activeBoot: Int? = null,
    val progressJson: String? = null,
) {
    val prescription: PrescriptionSnapshot get() = apiJson.decodeFromString(prescriptionJson)
    val progress: WorkoutProgress get() = progressJson?.let { apiJson.decodeFromString(it) } ?: WorkoutProgress()

    internal fun withProgress(progress: WorkoutProgress) = copy(progressJson = apiJson.encodeToString(progress))

    internal fun wallElapsedAt(now: ExecutionTime): Long? =
        startedAtMs?.let { ((finishedAtMs ?: now.wallMs) - it).coerceAtLeast(0) }

    fun elapsedAt(now: ExecutionTime): Long {
        val wall = activeWallMs ?: return elapsedMs
        val since = if (activeBoot != null && activeBoot == now.boot && activeMonotonicMs != null) {
            now.monotonicMs - activeMonotonicMs
        } else {
            now.wallMs - wall
        }
        return elapsedMs + since.coerceAtLeast(0)
    }
}

@Serializable
sealed interface SectionTarget {
    @Serializable
    @SerialName("component")
    data class Component(val key: String) : SectionTarget

    @Serializable
    @SerialName("routine")
    data class Routine(val id: String, val round: Int) : SectionTarget
}

@Entity(
    primaryKeys = ["executionId", "id"],
    foreignKeys = [ForeignKey(entity = WorkoutExecution::class, parentColumns = ["id"], childColumns = ["executionId"], onDelete = ForeignKey.CASCADE)],
)
data class TimerSection(
    val executionId: String,
    val id: String,
    val target: SectionTarget,
    val label: String,
    val startedAtMs: Long,
    val stoppedAtMs: Long? = null,
    val workoutElapsedAtStartMs: Long? = null,
    val closedElapsedMs: Long? = null,
    val position: Int? = null,
) {
    fun elapsedAt(execution: WorkoutExecution, now: ExecutionTime): Long {
        closedElapsedMs?.let { return it }
        stoppedAtMs?.let { return (it - startedAtMs).coerceAtLeast(0) }
        // Older paused sections can lack an active-clock offset. Estimate it from their
        // recorded start times so they still stop advancing whenever the session pauses.
        val start = workoutElapsedAtStartMs ?: execution.startedAtMs?.let { (startedAtMs - it).coerceAtLeast(0) }
        return (if (start != null) execution.elapsedAt(now) - start else now.wallMs - startedAtMs).coerceAtLeast(0)
    }
}

@Entity(
    primaryKeys = ["executionId", "id"],
    foreignKeys = [ForeignKey(entity = WorkoutExecution::class, parentColumns = ["id"], childColumns = ["executionId"], onDelete = ForeignKey.CASCADE)],
)
data class PendingMeasurement(
    val executionId: String,
    val id: String,
    val capturedAtMs: Long,
    val type: String,
    val payload: JsonElement,
    val pending: Boolean,
)

class ExecutionConverters {
    private val sectionJson = Json { classDiscriminator = "kind" }

    @TypeConverter
    fun encodeTarget(target: SectionTarget): String = sectionJson.encodeToString(SectionTarget.serializer(), target)

    @TypeConverter
    fun decodeTarget(value: String): SectionTarget = sectionJson.decodeFromString(SectionTarget.serializer(), value)

    @TypeConverter
    fun encodePayload(payload: JsonElement): String = payload.toString()

    @TypeConverter
    fun decodePayload(value: String): JsonElement = apiJson.parseToJsonElement(value)
}

internal val executionSchema = listOf(
    """CREATE TABLE WorkoutExecution (
        id TEXT NOT NULL PRIMARY KEY, origin TEXT NOT NULL, ownerId TEXT NOT NULL,
        sessionId TEXT NOT NULL, scheduledDate TEXT NOT NULL, prescriptionJson TEXT NOT NULL,
        revision TEXT NOT NULL, state TEXT NOT NULL, elapsedMs INTEGER NOT NULL,
        startedAtMs INTEGER, finishedAtMs INTEGER, activeWallMs INTEGER,
        activeMonotonicMs INTEGER, activeBoot INTEGER)""",
    "CREATE INDEX index_WorkoutExecution_origin_ownerId_sessionId ON WorkoutExecution (origin, ownerId, sessionId)",
    """CREATE TABLE TimerSection (
        executionId TEXT NOT NULL, id TEXT NOT NULL, target TEXT NOT NULL, label TEXT NOT NULL,
        startedAtMs INTEGER NOT NULL, stoppedAtMs INTEGER, PRIMARY KEY (executionId, id),
        FOREIGN KEY (executionId) REFERENCES WorkoutExecution (id) ON UPDATE NO ACTION ON DELETE CASCADE)""",
    """CREATE TABLE PendingMeasurement (
        executionId TEXT NOT NULL, id TEXT NOT NULL, capturedAtMs INTEGER NOT NULL,
        type TEXT NOT NULL, payload TEXT NOT NULL, pending INTEGER NOT NULL, PRIMARY KEY (executionId, id),
        FOREIGN KEY (executionId) REFERENCES WorkoutExecution (id) ON UPDATE NO ACTION ON DELETE CASCADE)""",
)

@Dao
interface ExecutionDao {
    @Query("SELECT * FROM WorkoutExecution WHERE origin = :origin AND ownerId = :owner AND state IN ('ready', 'active', 'paused') LIMIT 1")
    fun observeUnfinished(origin: String, owner: String): Flow<WorkoutExecution?>

    @Query("SELECT * FROM WorkoutExecution WHERE origin = :origin AND ownerId = :owner AND state IN ('ready', 'active', 'paused') LIMIT 1")
    suspend fun unfinished(origin: String, owner: String): WorkoutExecution?

    @Query("SELECT * FROM WorkoutExecution WHERE origin = :origin AND ownerId = :owner AND sessionId = :session LIMIT 1")
    fun observeSession(origin: String, owner: String, session: String): Flow<WorkoutExecution?>

    @Query("SELECT * FROM WorkoutExecution WHERE origin = :origin AND ownerId = :owner AND sessionId = :session LIMIT 1")
    suspend fun session(origin: String, owner: String, session: String): WorkoutExecution?

    @Query("SELECT * FROM WorkoutExecution WHERE origin = :origin AND ownerId = :owner AND id = :id")
    suspend fun read(origin: String, owner: String, id: String): WorkoutExecution?

    @Insert
    suspend fun insert(execution: WorkoutExecution)

    @Update
    suspend fun update(execution: WorkoutExecution)

    @Query("DELETE FROM WorkoutExecution WHERE origin = :origin AND ownerId = :owner AND id = :id")
    suspend fun delete(origin: String, owner: String, id: String)

    @Query("""
        SELECT TimerSection.* FROM TimerSection JOIN WorkoutExecution ON WorkoutExecution.id = executionId
        WHERE origin = :origin AND ownerId = :owner AND executionId = :id AND stoppedAtMs IS NULL
    """)
    fun observeOpenSection(origin: String, owner: String, id: String): Flow<TimerSection?>

    @Query("""
        SELECT PendingMeasurement.id FROM PendingMeasurement
        JOIN WorkoutExecution ON WorkoutExecution.id = executionId
        WHERE origin = :origin AND ownerId = :owner AND executionId = :id
    """)
    fun observeMeasurementIds(origin: String, owner: String, id: String): Flow<List<String>>

    @Query("""
        SELECT WorkoutExecution.* FROM WorkoutExecution
        WHERE origin = :origin AND ownerId = :owner AND scheduledDate = :date
    """)
    fun observeDay(origin: String, owner: String, date: String): Flow<List<WorkoutExecution>>

    @Query("""
        SELECT TimerSection.* FROM TimerSection JOIN WorkoutExecution ON WorkoutExecution.id = executionId
        WHERE origin = :origin AND ownerId = :owner AND executionId = :id
    """)
    fun observeSections(origin: String, owner: String, id: String): Flow<List<TimerSection>>

    @Query("SELECT * FROM TimerSection WHERE executionId = :id ORDER BY startedAtMs, rowid")
    suspend fun sections(id: String): List<TimerSection>

    @Query("SELECT * FROM TimerSection WHERE executionId = :execution AND id = :id")
    suspend fun section(execution: String, id: String): TimerSection?

    @Query("SELECT * FROM TimerSection WHERE executionId = :execution AND stoppedAtMs IS NULL")
    suspend fun openSection(execution: String): TimerSection?

    @Insert
    suspend fun insert(section: TimerSection)

    @Update
    suspend fun update(section: TimerSection)

    @Query("SELECT * FROM PendingMeasurement WHERE executionId = :id AND pending ORDER BY capturedAtMs, rowid")
    suspend fun pending(id: String): List<PendingMeasurement>

    @Query("SELECT * FROM PendingMeasurement WHERE executionId = :execution AND id = :id")
    suspend fun measurement(execution: String, id: String): PendingMeasurement?

    @Insert
    suspend fun insert(measurement: PendingMeasurement)

    @Update
    suspend fun update(measurement: PendingMeasurement)
}

data class ExecutionTime(val wallMs: Long, val monotonicMs: Long, val boot: Int?)

fun interface ExecutionClock {
    fun now(): ExecutionTime
}

class AndroidExecutionClock(context: Context) : ExecutionClock {
    private val resolver = context.applicationContext.contentResolver
    private val boot = Settings.Global.getInt(resolver, Settings.Global.BOOT_COUNT, -1).takeIf { it >= 0 }

    override fun now() = ExecutionTime(System.currentTimeMillis(), SystemClock.elapsedRealtime(), boot)
}

data class ExecutionAccount(val origin: String, val ownerId: String)

class ExecutionRepository(private val database: ScheduleDatabase, private val clock: ExecutionClock) {
    private val dao = database.executions()

    fun unfinished(account: ExecutionAccount) = dao.observeUnfinished(account.origin, account.ownerId)

    fun session(account: ExecutionAccount, session: String) =
        dao.observeSession(account.origin, account.ownerId, session)

    fun openSection(account: ExecutionAccount, id: String) =
        dao.observeOpenSection(account.origin, account.ownerId, id)

    fun observedSections(account: ExecutionAccount, id: String) =
        dao.observeSections(account.origin, account.ownerId, id)

    fun measurementIds(account: ExecutionAccount, id: String) =
        dao.observeMeasurementIds(account.origin, account.ownerId, id)

    fun day(account: ExecutionAccount, date: String) = dao.observeDay(account.origin, account.ownerId, date)

    fun now() = clock.now()

    suspend fun open(account: ExecutionAccount, session: String, date: String): WorkoutExecution =
        database.withTransaction {
            dao.session(account.origin, account.ownerId, session)?.let { return@withTransaction it }
            check(dao.unfinished(account.origin, account.ownerId) == null) { "Finish the open workout first." }
            val workout = database.workouts().readDay(account.origin, account.ownerId, date)
                .firstOrNull { it.sessionId == session }
            check(workout != null && workout.status == "planned" &&
                workout.prescriptionJson != null && workout.revision != null) {
                "Refresh this scheduled workout before starting."
            }
            WorkoutExecution(
                UUID.randomUUID().toString(), account.origin, account.ownerId, session, date,
                workout.prescriptionJson, workout.revision,
            ).also { dao.insert(it) }
        }

    suspend fun transition(
        account: ExecutionAccount, id: String, state: ExecutionState, selectForExecution: Boolean = false,
    ): WorkoutExecution = database.withTransaction {
        val execution = requireExecution(account, id)
        if (execution.state == state) return@withTransaction execution
        val now = clock.now()
        val updated = when (state) {
            ExecutionState.active -> {
                check(execution.state in listOf(ExecutionState.ready, ExecutionState.paused))
                check(!execution.progress.reviewing) { "Return to the workout before resuming." }
                execution.copy(
                    state = state, startedAtMs = execution.startedAtMs ?: now.wallMs,
                    activeWallMs = now.wallMs, activeMonotonicMs = now.monotonicMs, activeBoot = now.boot,
                )
            }
            ExecutionState.paused, ExecutionState.finished -> {
                check(execution.state == ExecutionState.active ||
                    (state == ExecutionState.finished && execution.state == ExecutionState.paused))
                if (state == ExecutionState.finished) dao.openSection(id)?.let { stop(it, execution, now) }
                execution.copy(
                    state = state, elapsedMs = execution.elapsedAt(now),
                    finishedAtMs = now.wallMs.takeIf { state == ExecutionState.finished },
                    activeWallMs = null, activeMonotonicMs = null, activeBoot = null,
                )
            }
            ExecutionState.ready, ExecutionState.synced -> error("Invalid local workout transition.")
        }
        val result = if (state == ExecutionState.active && selectForExecution) {
            val components = execution.prescription.components
            val section = dao.openSection(id)
            val position = execution.progress.selected ?: section?.componentPosition(components)
                ?: components.indices.firstOrNull()
            if (position != null && section == null && !components[position].explicitTimer &&
                execution.progress.component(position).status == ComponentStatus.Pending
            ) {
                insertComponentSection(updated, position, now)
            }
            updated.withProgress(execution.progress.copy(selected = position))
        } else updated
        dao.update(result)
        result
    }

    internal suspend fun selectComponent(account: ExecutionAccount, id: String, position: Int) =
        database.withTransaction {
            val execution = requireOpenExecution(account, id)
            val components = execution.prescription.components
            check(position in components.indices)
            val section = dao.openSection(id)
            val progress = execution.progress
            val selected = progress.selected ?: section?.componentPosition(components) ?: 0
            if (position == selected) return@withTransaction
            val now = clock.now()
            section?.let { stop(it, execution, now) }
            if (execution.state == ExecutionState.active && !components[position].explicitTimer &&
                progress.component(position).status == ComponentStatus.Pending
            ) {
                insertComponentSection(execution, position, now)
            }
            dao.update(execution.withProgress(progress.copy(selected = position, restUntilMs = null)))
        }

    internal suspend fun startComponent(account: ExecutionAccount, id: String, position: Int) =
        database.withTransaction {
            val execution = requireOpenExecution(account, id)
            val progress = execution.progress
            val section = dao.openSection(id)
            check(execution.state == ExecutionState.active && selectedPosition(execution, section) == position)
            check(execution.prescription.components[position].explicitTimer)
            if (section != null || progress.component(position).status != ComponentStatus.Pending) return@withTransaction
            insertComponentSection(execution, position, clock.now())
            dao.update(execution.withProgress(progress.copy(selected = position)))
        }

    internal suspend fun saveSetDraft(
        account: ExecutionAccount, id: String, position: Int, draft: StrengthSetDraft,
    ) = database.withTransaction {
        val execution = requireOpenExecution(account, id)
        check(execution.prescription.components.getOrNull(position)?.isStrength == true)
        val progress = execution.progress
        val result = progress.component(position)
        if (result.status != ComponentStatus.Pending || draft.ordinal < result.sets.size) return@withTransaction
        check(draft.ordinal == result.sets.size)
        if (result.draft == draft) return@withTransaction
        dao.update(execution.withProgress(progress.copy(
            components = progress.components + (position to result.copy(draft = draft)),
        )))
    }

    internal suspend fun editSet(
        account: ExecutionAccount, id: String, position: Int, ordinal: Int, set: StrengthSet,
    ) = database.withTransaction {
        val execution = requireOpenExecution(account, id)
        check(execution.prescription.components.getOrNull(position)?.isStrength == true)
        val progress = execution.progress
        val result = progress.component(position)
        check(ordinal in result.sets.indices && set.isValid()) { "Check the set values." }
        val sets = result.sets.toMutableList().apply { this[ordinal] = set }
        dao.update(execution.withProgress(progress.copy(
            components = progress.components + (position to result.copy(sets = sets)),
        )))
    }

    internal suspend fun recordSet(
        account: ExecutionAccount, id: String, position: Int, ordinal: Int, set: StrengthSet,
    ) = database.withTransaction {
        val execution = requireOpenExecution(account, id)
        val section = dao.openSection(id)
        check(execution.state == ExecutionState.active && selectedPosition(execution, section) == position)
        val component = execution.prescription.components[position]
        val progress = execution.progress
        val result = progress.component(position)
        if (result.status != ComponentStatus.Pending || ordinal < result.sets.size) return@withTransaction
        check(component.isStrength && ordinal == result.sets.size && set.isValid()) { "Check the set values." }
        val now = clock.now()
        val elapsed = execution.elapsedAt(now)
        check(elapsed >= (progress.restUntilMs ?: 0)) { "End the rest period before logging another set." }
        val sets = result.sets + set
        val complete = component.setTarget?.let { sets.size.toLong() >= it } == true
        if (complete) section?.let { stop(it, execution, now) }
        val restUntil = component.targets?.restSeconds?.takeIf { !complete && it > 0 }
            ?.let { elapsed + (it * 1000).toLong() }
        val status = if (complete) ComponentStatus.Complete else ComponentStatus.Pending
        dao.update(execution.withProgress(progress.copy(
            selected = position, components = progress.components + (position to ComponentProgress(sets, status)),
            restUntilMs = restUntil,
        )))
    }

    internal suspend fun endRest(account: ExecutionAccount, id: String) = database.withTransaction {
        val execution = requireOpenExecution(account, id)
        dao.update(execution.withProgress(execution.progress.copy(restUntilMs = null)))
    }

    internal suspend fun completeComponent(account: ExecutionAccount, id: String, position: Int) =
        database.withTransaction {
            val execution = requireOpenExecution(account, id)
            val section = dao.openSection(id)
            check(execution.state == ExecutionState.active && selectedPosition(execution, section) == position)
            val progress = execution.progress
            val result = progress.component(position)
            if (result.status != ComponentStatus.Pending) return@withTransaction
            section?.let { stop(it, execution, clock.now()) }
            dao.update(execution.withProgress(progress.copy(
                selected = position,
                components = progress.components + (position to result.copy(status = ComponentStatus.Complete, draft = null)),
                restUntilMs = null,
            )))
        }

    internal suspend fun beginReview(account: ExecutionAccount, id: String) = database.withTransaction {
        val execution = requireExecution(account, id)
        if (execution.progress.reviewing) return@withTransaction
        val paused = transition(account, id, ExecutionState.paused)
        dao.update(paused.withProgress(paused.progress.copy(reviewing = true)))
    }

    internal suspend fun leaveReview(account: ExecutionAccount, id: String) = database.withTransaction {
        val execution = requireExecution(account, id)
        if (execution.state == ExecutionState.paused) {
            dao.update(execution.withProgress(execution.progress.copy(reviewing = false)))
        }
    }

    internal suspend fun reviewData(account: ExecutionAccount, id: String): WorkoutReviewData =
        database.withTransaction { WorkoutReviewData(sections(account, id), pending(account, id), clock.now()) }

    internal suspend fun saveReview(account: ExecutionAccount, id: String, edits: WorkoutReviewEdits) =
        database.withTransaction {
            val execution = requireExecution(account, id)
            if (execution.state == ExecutionState.finished) return@withTransaction
            val progress = execution.progress
            check(execution.state == ExecutionState.paused && progress.reviewing)
            check(edits.notes.length <= 10_000) { "Use 10,000 characters or fewer for notes." }
            val positions = execution.prescription.components.indices
            check(edits.components.keys == positions.toSet())
            for ((position, result) in edits.components) {
                val original = progress.component(position)
                val expected = if (original.status == ComponentStatus.Pending) ComponentStatus.Skipped else original.status
                check(result.status == expected) {
                    "Mark unfinished components as skipped before saving."
                }
                check(result.sets.size == original.sets.size && result.sets.all(StrengthSet::isValid))
            }
            for ((eventId, payload) in edits.measurements) {
                val event = checkNotNull(dao.measurement(id, eventId))
                check(event.type == "aerobic_sample" && event.pending)
                dao.update(event.copy(payload = payload))
            }
            val finished = transition(account, id, ExecutionState.finished)
            dao.update(finished.withProgress(progress.copy(
                components = edits.components.mapValues { (_, result) -> result.copy(draft = null) },
                notes = edits.notes, reviewing = false, restUntilMs = null,
            )))
        }

    suspend fun reset(account: ExecutionAccount, id: String) {
        database.withTransaction {
            val execution = dao.read(account.origin, account.ownerId, id) ?: return@withTransaction
            check(execution.state == ExecutionState.active || execution.state == ExecutionState.paused) {
                "Only an active or paused workout can be reset."
            }
            dao.delete(account.origin, account.ownerId, id)
        }
    }

    suspend fun startSection(
        account: ExecutionAccount, id: String, sectionId: String, target: SectionTarget, label: String,
        previousSectionId: String? = null,
    ): TimerSection = database.withTransaction {
        val execution = requireExecution(account, id)
        dao.section(id, sectionId)?.let { return@withTransaction it }
        check(execution.state == ExecutionState.active) { "Resume the workout before changing components." }
        val previous = dao.openSection(id)
        check(previous?.id == previousSectionId) { "The active component changed. Try again." }
        val now = clock.now()
        val startedAt = previous?.let { stop(it, execution, now).stoppedAtMs } ?: now.wallMs
        TimerSection(id, sectionId, target, label, startedAt, workoutElapsedAtStartMs = execution.elapsedAt(now))
            .also { dao.insert(it) }
    }

    suspend fun stopSection(account: ExecutionAccount, id: String, sectionId: String): TimerSection =
        database.withTransaction {
            val execution = requireExecution(account, id)
            val section = checkNotNull(dao.section(id, sectionId))
            if (section.stoppedAtMs != null) section else stop(section, execution, clock.now())
        }

    suspend fun record(
        account: ExecutionAccount, id: String, eventId: String, capturedAtMs: Long, type: String,
        payload: JsonElement,
    ): PendingMeasurement = database.withTransaction {
        val execution = requireExecution(account, id)
        dao.measurement(id, eventId)?.let { return@withTransaction it }
        check(execution.state in listOf(ExecutionState.active, ExecutionState.paused))
        PendingMeasurement(id, eventId, capturedAtMs, type, payload, pending = true).also { dao.insert(it) }
    }

    suspend fun sections(account: ExecutionAccount, id: String): List<TimerSection> =
        dao.sections(requireExecution(account, id).id)

    suspend fun pending(account: ExecutionAccount, id: String): List<PendingMeasurement> =
        dao.pending(requireExecution(account, id).id)

    private suspend fun requireExecution(account: ExecutionAccount, id: String) =
        checkNotNull(dao.read(account.origin, account.ownerId, id)) { "Workout execution unavailable." }

    private suspend fun requireOpenExecution(account: ExecutionAccount, id: String): WorkoutExecution =
        requireExecution(account, id).also {
            check(it.state == ExecutionState.active || it.state == ExecutionState.paused)
            check(!it.progress.reviewing) { "Return to the workout first." }
        }

    private fun selectedPosition(execution: WorkoutExecution, section: TimerSection?) =
        execution.progress.selected ?: section?.componentPosition(execution.prescription.components) ?: 0

    private suspend fun insertComponentSection(execution: WorkoutExecution, position: Int, now: ExecutionTime) {
        val component = execution.prescription.components[position]
        dao.insert(TimerSection(
            execution.id, UUID.randomUUID().toString(),
            SectionTarget.Component(component.key?.takeIf(String::isNotBlank) ?: "local:$position"),
            component.name, now.wallMs, workoutElapsedAtStartMs = execution.elapsedAt(now), position = position,
        ))
    }

    private suspend fun stop(section: TimerSection, execution: WorkoutExecution, now: ExecutionTime): TimerSection =
        section.copy(
            stoppedAtMs = now.wallMs.coerceAtLeast(section.startedAtMs),
            closedElapsedMs = section.workoutElapsedAtStartMs?.let { section.elapsedAt(execution, now) },
        ).also { dao.update(it) }
}
