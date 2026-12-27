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
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.doubleOrNull

@Suppress("EnumEntryName")
enum class ExecutionState { ready, active, paused, finished, synced }

internal const val EXECUTION_EXPIRY_MS = 6L * 60 * 60 * 1000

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

    internal val needsStrengthSetSync
        get() = state == ExecutionState.synced && !progress.strengthSetsSynced &&
            progress.components.values.any { it.sets.isNotEmpty() }

    internal fun withProgress(progress: WorkoutProgress) = copy(progressJson = apiJson.encodeToString(progress))

    internal fun wallElapsedAt(now: ExecutionTime): Long? =
        startedAtMs?.let { ((finishedAtMs ?: now.wallMs) - it).coerceAtLeast(0) }

    private fun activeAgeAt(now: ExecutionTime): Long {
        val wall = activeWallMs ?: return 0L
        val since = if (activeBoot != null && activeBoot == now.boot && activeMonotonicMs != null) {
            now.monotonicMs - activeMonotonicMs
        } else {
            now.wallMs - wall
        }
        return since.coerceAtLeast(0)
    }

    internal fun remainingActiveMs(now: ExecutionTime) = EXECUTION_EXPIRY_MS - activeAgeAt(now)

    internal fun isExpired(now: ExecutionTime) =
        state == ExecutionState.active && remainingActiveMs(now) <= 0

    fun elapsedAt(now: ExecutionTime): Long = elapsedMs + activeAgeAt(now)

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

    @Query("SELECT * FROM WorkoutExecution WHERE origin = :origin AND ownerId = :owner AND sessionId LIKE 'v2-runtime:%'")
    suspend fun accountV2(origin: String, owner: String): List<WorkoutExecution>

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
        SELECT PendingMeasurement.* FROM PendingMeasurement
        JOIN WorkoutExecution ON WorkoutExecution.id = executionId
        WHERE origin = :origin AND ownerId = :owner AND executionId = :id
    """)
    fun observeMeasurements(origin: String, owner: String, id: String): Flow<List<PendingMeasurement>>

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

    @Query("DELETE FROM PendingMeasurement WHERE executionId = :execution AND id = :id")
    suspend fun deleteMeasurement(execution: String, id: String)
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

    internal fun observeActiveTimer(account: ExecutionAccount, id: String) =
        database.invalidationTracker.createFlow("WorkoutExecution", "TimerSection")
            .map { activeTimer(account, id) }
            .distinctUntilChanged()

    internal suspend fun activeTimer(account: ExecutionAccount, id: String): ActiveWorkoutTimer? =
        database.withTransaction {
            val execution = read(account, id)?.takeIf { it.state == ExecutionState.active }
                ?: return@withTransaction null
            ActiveWorkoutTimer(
                execution.copy(progressJson = null), dao.openSection(id), execution.progress.restUntilMs,
            )
        }

    internal suspend fun pauseFromNotification(account: ExecutionAccount, id: String, generation: Long) =
        database.withTransaction {
            val execution = read(account, id) ?: return@withTransaction
            if (execution.state == ExecutionState.active && execution.activeMonotonicMs == generation &&
                !execution.isExpired(clock.now())
            ) {
                transition(account, id, ExecutionState.paused)
            }
        }

    internal suspend fun read(account: ExecutionAccount, id: String) =
        dao.read(account.origin, account.ownerId, id)

    fun unfinished(account: ExecutionAccount) = dao.observeUnfinished(account.origin, account.ownerId)

    fun session(account: ExecutionAccount, session: String) =
        dao.observeSession(account.origin, account.ownerId, session)

    fun openSection(account: ExecutionAccount, id: String) =
        dao.observeOpenSection(account.origin, account.ownerId, id)

    fun observedSections(account: ExecutionAccount, id: String) =
        dao.observeSections(account.origin, account.ownerId, id)

    fun observedMeasurements(account: ExecutionAccount, id: String) =
        dao.observeMeasurements(account.origin, account.ownerId, id)

    fun measurementIds(account: ExecutionAccount, id: String) =
        dao.observeMeasurements(account.origin, account.ownerId, id).map { records ->
            records.flatMap { record -> listOfNotNull(record.id, legacyCyclingSlot(record)) }.distinct()
        }

    fun day(account: ExecutionAccount, date: String) = dao.observeDay(account.origin, account.ownerId, date)

    fun now() = clock.now()

    suspend fun open(account: ExecutionAccount, session: String, date: String): WorkoutExecution =
        database.withTransaction {
            check(!session.startsWith("v2-runtime:") && !session.startsWith("v2-history:")) { "Use the published workout journal." }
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
            ).withProgress(WorkoutProgress(timezone = workout.timezone)).also { dao.insert(it) }
        }

    internal suspend fun openV2(account: ExecutionAccount, binding: V2RuntimeBinding): WorkoutExecution =
        database.withTransaction {
            val published = binding.published
            val session = v2RuntimeSessionId(published.executionId)
            val existing = dao.session(account.origin, account.ownerId, session)
            if (existing != null) {
                require(existing.progress.v2Runtime == binding) { "The published workout changed; saved results are retained." }
                return@withTransaction existing
            }
            check(dao.unfinished(account.origin, account.ownerId) == null) { "Finish the open workout first." }
            WorkoutExecution(
                UUID.randomUUID().toString(), account.origin, account.ownerId, session,
                published.plannedLocalDate, binding.prescriptionJson(), published.revision.toString(),
            ).withProgress(WorkoutProgress(timezone = published.timezone, v2Runtime = binding))
                .also { dao.insert(it) }
        }

    internal suspend fun stageV2(account: ExecutionAccount, id: String): V2OfflineAttempt =
        database.withTransaction {
            val execution = requireExecution(account, id)
            val binding = checkNotNull(execution.progress.v2Runtime)
            val published = binding.published
            val journal = V2OfflineRepository(database)
            val prior = database.v2Offline().attempt(account.origin, account.ownerId,
                published.programId, published.executionId, id)
            if (prior != null) return@withTransaction prior
            val attempt = buildV2RuntimeAttempt(execution, reviewData(account, id))
            journal.stage(account, published, attempt, clock.now().wallMs)
        }

    internal suspend fun saveV2Review(account: ExecutionAccount, id: String, edits: WorkoutReviewEdits) =
        database.withTransaction {
            check(requireExecution(account, id).isV2Runtime)
            saveReview(account, id, edits)
            stageV2(account, id)
        }

    internal suspend fun acknowledgeV2(
        account: ExecutionAccount, id: String, ack: V2CompletionAck,
    ) = database.withTransaction {
        val execution = requireExecution(account, id)
        val binding = checkNotNull(execution.progress.v2Runtime)
        V2OfflineRepository(database).acknowledge(account, binding.published, id, ack)
        dao.update(execution.copy(state = ExecutionState.synced).withProgress(
            execution.progress.copy(strengthSetsSynced = true, reviewing = false,
                v2ReceiptId = ack.receiptId,
                v2AcknowledgedAtMs = execution.progress.v2AcknowledgedAtMs ?: clock.now().wallMs)))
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
                ).withProgress(execution.progress.copy(autoPausedAtMs = null))
            }
            ExecutionState.paused, ExecutionState.finished -> {
                check(execution.state == ExecutionState.active ||
                    (state == ExecutionState.finished && execution.state == ExecutionState.paused))
                if (state == ExecutionState.finished) dao.openSection(id)?.let { stop(it, execution, now) }
                execution.copy(
                    state = state, elapsedMs = execution.elapsedAt(now),
                    finishedAtMs = (execution.progress.autoPausedAtMs ?: now.wallMs)
                        .takeIf { state == ExecutionState.finished },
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
            updated.withProgress(updated.progress.copy(selected = position))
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
        if (result.status == ComponentStatus.Skipped || draft.ordinal in result.setsByOrdinal) return@withTransaction
        check(draft.ordinal >= 0)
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

    internal suspend fun deleteSet(account: ExecutionAccount, id: String, position: Int, setId: String) =
        database.withTransaction {
            val execution = requireOpenExecution(account, id)
            val progress = execution.progress
            val result = progress.component(position)
            if (result.records.none { it.id == setId }) return@withTransaction
            var updated = result.withSets(result.records.zip(result.sets).filter { it.first.id != setId })
            if (result.autoCompleted && updated.sets.size < (execution.prescription.components[position].setTarget ?: 0)) {
                updated = updated.copy(status = ComponentStatus.Pending, autoCompleted = false)
            }
            dao.update(execution.withProgress(progress.copy(
                components = progress.components + (position to updated),
                restUntilMs = null,
            )))
        }

    internal suspend fun recordSet(
        account: ExecutionAccount, id: String, position: Int, ordinal: Int, set: StrengthSet, eventId: String? = null,
    ) = database.withTransaction {
        val execution = requireOpenExecution(account, id)
        val section = dao.openSection(id)
        check(execution.state == ExecutionState.active && selectedPosition(execution, section) == position)
        val component = execution.prescription.components[position]
        val progress = execution.progress
        val result = progress.component(position)
        if (result.status == ComponentStatus.Skipped || ordinal in result.setsByOrdinal ||
            result.records.any { it.id == eventId }) return@withTransaction
        check(component.isStrength && ordinal >= 0 && set.isValid()) { "Check the set values." }
        val now = clock.now()
        val elapsed = execution.elapsedAt(now)
        check(elapsed >= (progress.restUntilMs ?: 0)) { "End the rest period before logging another set." }
        if (section == null) insertComponentSection(execution, position, now)
        val record = SetRecord(ordinal, eventId ?: UUID.randomUUID().toString(), now.wallMs)
        val updated = result.withSets(result.records.zip(result.sets) + (record to set))
        val reachedTarget = component.setTarget?.let { updated.sets.size.toLong() >= it } == true
        val complete = reachedTarget || result.status == ComponentStatus.Complete
        if (complete) dao.openSection(id)?.let { stop(it, execution, now) }
        val restUntil = component.targets?.restSeconds?.takeIf { !complete && it > 0 }
            ?.let { elapsed + (it * 1000).toLong() }
        val status = if (complete) ComponentStatus.Complete else ComponentStatus.Pending
        val updatedComponents = progress.components + (position to updated.copy(
            status = status, draft = null,
            autoCompleted = result.autoCompleted || (reachedTarget && result.status == ComponentStatus.Pending),
        ))
        val nextPosition = if (complete) nextPendingComponent(
            execution.prescription.components.size, position, updatedComponents,
        ) else null
        if (nextPosition != null && execution.state == ExecutionState.active &&
            !execution.prescription.components[nextPosition].explicitTimer) {
            insertComponentSection(execution, nextPosition, now)
        }
        dao.update(execution.withProgress(progress.copy(
            selected = nextPosition ?: position,
            components = updatedComponents,
            restUntilMs = restUntil,
        )))
    }

    /**
     * Advance only to the next unfinished component in prescription order.
     * Never interpret "finish exercise" as evidence that missing sets were performed.
     * Returning null leaves the final component selected so Review workout remains explicit.
     */
    private fun nextPendingComponent(
        count: Int, current: Int, progress: Map<Int, ComponentProgress>,
    ): Int? = (((current + 1) until count).toList() + (0 until current).toList()).firstOrNull {
        (progress[it]?.status ?: ComponentStatus.Pending) == ComponentStatus.Pending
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
            if (result.status == ComponentStatus.Skipped) return@withTransaction
            section?.let { stop(it, execution, clock.now()) }
            val nextProgress = progress.components + (position to result.copy(
                status = ComponentStatus.Complete, draft = null, autoCompleted = false,
            ))
            val nextPosition = nextPendingComponent(execution.prescription.components.size, position, nextProgress)
            if (nextPosition != null && !execution.prescription.components[nextPosition].explicitTimer) {
                insertComponentSection(execution, nextPosition, clock.now())
            }
            dao.update(execution.withProgress(progress.copy(
                selected = nextPosition ?: position,
                components = nextProgress,
                restUntilMs = null,
            )))
        }

    internal suspend fun stopComponent(account: ExecutionAccount, id: String, position: Int) =
        database.withTransaction {
            val execution = requireOpenExecution(account, id)
            val section = dao.openSection(id) ?: return@withTransaction
            check(selectedPosition(execution, section) == position)
            stop(section, execution, clock.now())
        }

    internal suspend fun updateComponent(
        account: ExecutionAccount, id: String, position: Int, durationMin: Long?, rounds: Long?, notes: String, rpe: Double?,
    ) = database.withTransaction {
        val execution = requireOpenExecution(account, id)
        check(position in execution.prescription.components.indices)
        val progress = execution.progress
        val result = progress.component(position).copy(durationMin = durationMin, rounds = rounds, notes = notes, rpe = rpe)
        check(result.validActuals())
        dao.update(execution.withProgress(progress.copy(components = progress.components + (position to result))))
    }

    internal suspend fun saveBenchmark(account: ExecutionAccount, id: String, position: Int, result: BenchmarkResult) =
        database.withTransaction {
            val execution = requireOpenExecution(account, id)
            val component = execution.prescription.components.getOrNull(position)
            check(component?.samplingProtocol?.kind?.value == "cycling_benchmark") {
                "Only cycling benchmark components accept benchmark results."
            }
            check(result.isValid()) { "Enter a valid bike, resistance, target cadence and benchmark result." }
            val progress = execution.progress
            dao.update(execution.withProgress(progress.copy(
                components = progress.components + (position to progress.component(position).copy(benchmark = result)),
            )))
        }

    internal suspend fun beginReview(account: ExecutionAccount, id: String) = database.withTransaction {
        val execution = requireExecution(account, id)
        if (execution.progress.reviewing) return@withTransaction
        check(!execution.isV2Runtime || execution.state !in listOf(ExecutionState.finished, ExecutionState.synced)) { "Saved workout results cannot be edited yet." }
        if (execution.state == ExecutionState.finished || execution.state == ExecutionState.synced) {
            dao.update(execution.withProgress(execution.progress.copy(reviewing = true)))
            return@withTransaction
        }
        val paused = transition(account, id, ExecutionState.paused)
        dao.update(paused.withProgress(paused.progress.copy(reviewing = true)))
    }

    internal suspend fun leaveReview(account: ExecutionAccount, id: String) = database.withTransaction {
        val execution = requireExecution(account, id)
        if (execution.progress.reviewing) {
            dao.update(execution.withProgress(execution.progress.copy(reviewing = false)))
        }
    }

    internal suspend fun prepareSync(account: ExecutionAccount, id: String, timezone: String? = null): JsonObject =
        database.withTransaction {
            val execution = requireExecution(account, id)
            check(!execution.isV2Runtime) { "This workout cannot use the selected synchronization path." }
            val progress = execution.progress
            check((execution.state == ExecutionState.finished || execution.needsStrengthSetSync) && !progress.reviewing)
            check(progress.conflictRevision == null) { "Review the server changes before syncing again." }
            (progress.syncPayload as? JsonObject)?.let { return@withTransaction it }
            val forSync = execution.withProgress(progress.copy(
                timezone = progress.timezone ?: timezone,
                remoteCompleted = progress.remoteCompleted || execution.state == ExecutionState.synced,
            ))
            val date = progress.completedDate ?: forSync.completionDate()
            val payload = forSync.completionPayload(reviewData(account, id))
            dao.update(forSync.copy(state = ExecutionState.finished).withProgress(forSync.progress.copy(
                syncPayload = payload, completedDate = date,
            )))
            payload
        }

    internal suspend fun markSynced(account: ExecutionAccount, id: String, payload: JsonObject, revision: String, confirmedUnavailable: JsonArray? = null) =
        database.withTransaction {
            val execution = requireExecution(account, id)
            check(execution.progress.syncPayload == payload)
            val progress = execution.progress
            val sentSetDetails = (payload["componentResults"] as? JsonArray).orEmpty().any {
                (it as? JsonObject)?.get("strengthSets") is JsonArray
            }
            val needsFollowUp = progress.editsAfterSyncAttempt ||
                (!sentSetDetails && progress.components.values.any { it.sets.isNotEmpty() })
            val state = if (needsFollowUp) ExecutionState.finished else ExecutionState.synced
            dao.update(execution.copy(state = state, revision = revision).withProgress(progress.copy(
                syncPayload = null, remoteCompleted = true, editsAfterSyncAttempt = false,
                strengthSetsSynced = !needsFollowUp,
                unavailableMeasurements = if (needsFollowUp || confirmedUnavailable == null) progress.unavailableMeasurements else confirmedUnavailable.mapNotNull { raw ->
                    val value = raw as? JsonObject ?: return@mapNotNull null
                    val measurement = value["measurement"] as? JsonObject ?: return@mapNotNull null
                    val scope = measurement.string("scope") ?: return@mapNotNull null
                    val field = measurement.string("field") ?: return@mapNotNull null
                    UnavailableOutcome(OutcomeReference(scope, field, measurement.string("componentKey"), measurement.string("cueKey")), value.string("reason") ?: return@mapNotNull null)
                },
            )))
            needsFollowUp
        }

    internal suspend fun rejectSync(account: ExecutionAccount, id: String) = database.withTransaction {
        val execution = requireExecution(account, id)
        dao.update(execution.withProgress(execution.progress.copy(syncPayload = null, editsAfterSyncAttempt = false)))
    }

    internal suspend fun flagSyncConflict(
        account: ExecutionAccount, id: String, revision: String, completed: Boolean,
    ) = database.withTransaction {
        val execution = requireExecution(account, id)
        dao.update(execution.withProgress(execution.progress.copy(
            syncPayload = null, editsAfterSyncAttempt = false, conflictRevision = revision, remoteCompleted = completed,
        )))
    }

    internal suspend fun acceptSyncConflict(account: ExecutionAccount, id: String) = database.withTransaction {
        val execution = requireExecution(account, id)
        val progress = execution.progress
        val revision = progress.conflictRevision ?: return@withTransaction
        dao.update(execution.copy(revision = revision).withProgress(progress.copy(conflictRevision = null)))
    }

    internal suspend fun reviewData(account: ExecutionAccount, id: String): WorkoutReviewData =
        database.withTransaction { WorkoutReviewData(sections(account, id), pending(account, id), clock.now()) }

    internal suspend fun saveReview(account: ExecutionAccount, id: String, edits: WorkoutReviewEdits) =
        database.withTransaction {
            val execution = requireExecution(account, id)
            val progress = execution.progress
            if (!progress.reviewing) return@withTransaction
            check(execution.state in listOf(ExecutionState.paused, ExecutionState.finished, ExecutionState.synced))
            check(edits.notes.length <= 10_000) { "Use 10,000 characters or fewer for notes." }
            check(edits.sessionRpe == null || edits.sessionRpe.isFinite() && edits.sessionRpe in 1.0..10.0) {
                "Choose a session RPE between 1 and 10, or leave it blank."
            }
            val positions = execution.prescription.components.indices
            check(edits.components.keys == positions.toSet())
            for ((position, result) in edits.components) {
                val original = progress.component(position)
                val expected = if (original.status == ComponentStatus.Pending) ComponentStatus.Skipped else original.status
                val outcome = result.outcome
                check(if (outcome == null) result.status == expected
                    else outcome.valid() && result.status == outcome.status.legacyStatus) {
                    "Review the declared component outcome before saving."
                }
                check(result.sets.all(StrengthSet::isValid) && result.validActuals())
                check(if (result.setRecords.isEmpty() && result.sets.isNotEmpty()) {
                    result.sets.size == original.sets.size
                } else result.records.all { it in original.records } && result.records.size == result.sets.size)
            }
            val declared = edits.components.values.count { it.outcome != null }
            check(declared == 0 || progress.remoteCompleted || execution.state == ExecutionState.synced ||
                declared == positions.count()) { "Declare every component outcome before completing a workout." }
            for ((eventId, payload) in edits.measurements) {
                val event = checkNotNull(dao.measurement(id, eventId))
                check(event.type == "aerobic_sample")
                dao.update(event.copy(payload = payload))
            }
            for (eventId in edits.deletedMeasurements) dao.deleteMeasurement(id, eventId)
            val finished = if (execution.state == ExecutionState.paused) {
                transition(account, id, ExecutionState.finished)
            } else execution.copy(state = ExecutionState.finished)
            dao.update(finished.withProgress(progress.copy(
                remoteCompleted = progress.remoteCompleted || execution.state == ExecutionState.synced,
                editsAfterSyncAttempt = progress.syncPayload != null,
                completedDate = progress.completedDate ?: finished.takeIf { progress.timezone != null }?.completionDate(),
                components = edits.components.mapValues { (position, result) ->
                    val original = progress.component(position)
                    val records = if (result.setRecords.isEmpty() && result.sets.isNotEmpty()) original.records
                        else result.setRecords
                    result.copy(draft = null, setRecords = records)
                },
                notes = edits.notes, sessionRpe = edits.sessionRpe,
                unavailableMeasurements = edits.unavailableMeasurements ?: progress.unavailableMeasurements,
                reviewing = false, restUntilMs = null,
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

    suspend fun expireIfStale(account: ExecutionAccount, id: String): Boolean =
        database.withTransaction {
            val execution = read(account, id) ?: return@withTransaction false
            val now = clock.now()
            if (!execution.isExpired(now)) return@withTransaction false
            val remaining = execution.remainingActiveMs(now)
            val cutoff = now.copy(
                wallMs = (now.wallMs + remaining).coerceAtLeast(checkNotNull(execution.activeWallMs)),
                monotonicMs = now.monotonicMs + remaining,
            )
            val closed = dao.openSection(id)?.let { stop(it, execution, cutoff) }
            val pausedAt = maxOf(closed?.stoppedAtMs ?: cutoff.wallMs,
                dao.sections(id).lastOrNull()?.stoppedAtMs ?: cutoff.wallMs)
            dao.update(execution.copy(
                state = ExecutionState.paused, elapsedMs = execution.elapsedMs + EXECUTION_EXPIRY_MS,
                activeWallMs = null, activeMonotonicMs = null, activeBoot = null,
            ).withProgress(execution.progress.copy(autoPausedAtMs = pausedAt)))
            true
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
        if (eventId.startsWith("4x4:")) {
            dao.pending(id).firstOrNull { legacyCyclingSlot(it) == eventId }?.let { return@withTransaction it }
        }
        PendingMeasurement(id, eventId, capturedAtMs, type, payload, pending = true).also { dao.insert(it) }
    }

    suspend fun correctMeasurement(
        account: ExecutionAccount, id: String, eventId: String, payload: JsonObject,
    ) = database.withTransaction {
        val execution = requireOpenExecution(account, id)
        val original = checkNotNull(dao.measurement(execution.id, eventId)) { "Observation not found." }
        check(original.type == "aerobic_sample") { "Only aerobic observations can be edited." }
        val prior = checkNotNull(original.payload as? JsonObject)
        val editable = setOf("watts", "rpm", "resistance", "talk")
        check((prior.keys - editable).all { prior[it] == payload[it] }) {
            "Observation timing and component attribution cannot be edited."
        }
        check((payload.keys - editable).all { it in prior.keys }) {
            "Observation timing and component attribution cannot be edited."
        }
        fun numeric(field: String, max: Double) {
            payload[field]?.let { value ->
                val number = (value as? kotlinx.serialization.json.JsonPrimitive)?.doubleOrNull
                check(number != null && number.isFinite() && number in 0.0..max) { "Invalid $field." }
            }
        }
        numeric("watts", 10_000.0)
        numeric("rpm", 1_000.0)
        numeric("resistance", 10_000.0)
        payload["talk"]?.let {
            val value = (it as? kotlinx.serialization.json.JsonPrimitive)?.content
            check(value in listOf("POS", "EQ", "NEG")) { "Invalid talk test." }
        }
        check(editable.any { payload[it] != null }) { "Keep at least one observation value." }
        dao.update(original.copy(payload = payload, pending = true))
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

private fun legacyCyclingSlot(record: PendingMeasurement): String? {
    val sample = record.payload as? JsonObject ?: return null
    val key = sample.string("componentKey") ?: return null
    val bout = sample.string("bout") ?: return null
    val minute = sample.string("minute") ?: return null
    return "4x4:$key:$bout:$minute"
}

