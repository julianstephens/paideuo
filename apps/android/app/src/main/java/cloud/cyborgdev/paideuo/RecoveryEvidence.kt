package cloud.cyborgdev.paideuo

import androidx.room.withTransaction
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.decodeFromString
import retrofit2.HttpException

// Wire types intentionally omit absent optional properties but always include
// resolvedAt (including explicit null). The server rejects unknown properties.
@Serializable
data class RecoveryOutcome(
    val componentKey: String,
    val status: String,
    val resolvedAt: Long?,
    val reason: String? = null,
    val actualDurationSeconds: Int? = null,
) {
    internal fun valid() = status in recoveryStatuses &&
        (if (status == "unresolved") resolvedAt == null else (resolvedAt ?: 0) > 0) &&
        (reason == null || (status in listOf("modified", "skipped") && reason.isNotBlank() && reason.length <= 10000)) &&
        (actualDurationSeconds == null || (performed && actualDurationSeconds in 0..86400))
    internal val performed get() = status in listOf("completed_as_prescribed", "modified")
}

internal val recoveryStatuses = listOf("unresolved", "completed_as_prescribed", "modified", "skipped")
internal fun recoveryStatusLabel(status: String) = when (status) {
    "completed_as_prescribed" -> "As prescribed"
    "modified" -> "Modified"
    "skipped" -> "Skipped"
    else -> "Unresolved"
}

@Serializable
data class RecoveryLogRequest(
    val schemaVersion: Int,
    val occurrenceKey: String,
    val snapshotHash: String,
    val date: String,
    val expectedVersion: Int,
    val operationId: String,
    val activities: List<RecoveryOutcome>,
    val notes: String,
)

@Serializable
data class RecoveryLogReceipt(
    val schemaVersion: Int,
    val occurrenceKey: String,
    val snapshotHash: String,
    val date: String,
    val version: Int,
    val operationId: String,
    val recordedAt: Long,
    val snapshot: RecoverySnapshot,
    val activities: List<RecoveryOutcome>,
    val notes: String,
    val contentHash: String,
    val replayed: Boolean = false,
) {
    internal fun valid() = schemaVersion == 1 && version > 0 && recordedAt > 0 &&
        contentHash.matches(Regex("[a-f0-9]{64}")) && operationId.isNotBlank() &&
        snapshot.evidenceValid() && snapshot.matches(RecoveryAssignment("assigned", occurrenceKey, snapshotHash, snapshot.title), date) &&
        activities.map { it.componentKey } == snapshot.activities.map { it.componentKey } &&
        activities.all { it.valid() } && notes.length <= 10000

    internal fun acknowledges(request: RecoveryLogRequest, pinned: RecoverySnapshot) =
        valid() && snapshot == pinned && occurrenceKey == request.occurrenceKey &&
            snapshotHash == request.snapshotHash && date == request.date &&
            operationId == request.operationId && version == request.expectedVersion + 1 &&
            activities == request.activities && notes == request.notes
}

@Serializable
data class RecoveryLogRange(val start: String, val end: String, val logs: List<RecoveryLogReceipt>)

@Serializable
data class RecoveryLogHistory(
    val occurrenceKey: String,
    val latest: RecoveryLogReceipt?,
    val versions: List<RecoveryLogReceipt>,
) {
    internal fun verified(key: String): RecoveryLogReceipt? {
        require(occurrenceKey == key && versions.all { it.valid() && it.occurrenceKey == key })
        require(versions.map { it.version } == (1..versions.size).toList())
        require(versions.map { it.operationId }.distinct().size == versions.size)
        require(versions.all { it.snapshot == versions.first().snapshot })
        require(latest == versions.lastOrNull())
        return latest
    }
}

@Serializable
data class RecoveryTimer(val componentKey: String, val startedMs: Long, val boot: Int) {
    internal fun seconds(now: ExecutionTime): Int? =
        if (now.boot == boot && now.monotonicMs >= startedMs)
            ((now.monotonicMs - startedMs) / 1000).takeIf { it <= 86400 }?.toInt()
        else null
}

@Serializable
data class RecoveryDraft(
    val baseVersion: Int,
    val activities: List<RecoveryOutcome>,
    val notes: String,
    val timer: RecoveryTimer? = null,
    // A timed duration is not itself an outcome. Keep it separately until the
    // athlete explicitly chooses how the activity was performed.
    val capturedSeconds: Map<String, Int> = emptyMap(),
)

@Serializable
data class RecoveryEvidence(
    val snapshot: RecoverySnapshot,
    val latest: RecoveryLogReceipt? = null,
    val draft: RecoveryDraft? = null,
    val pending: RecoveryLogRequest? = null,
    val rejected: Boolean = false,
) {
    internal val hasEvidence get() = latest != null || draft != null || pending != null
    internal fun editDraft() = draft ?: RecoveryDraft(
        latest?.version ?: 0,
        latest?.activities ?: snapshot.activities.map { RecoveryOutcome(it.componentKey, "unresolved", null) },
        latest?.notes.orEmpty(),
    )
    internal val draftConflict get() = draft?.let { it.baseVersion != (latest?.version ?: 0) } == true

    internal fun merge(receipt: RecoveryLogReceipt): RecoveryEvidence {
        require(receipt.valid() && receipt.occurrenceKey == snapshot.occurrenceKey)
        if (latest != null) {
            require(latest.snapshot == receipt.snapshot)
            if (receipt.version < latest.version) return this
            if (receipt.version == latest.version) {
                require(receipt.copy(replayed = false) == latest.copy(replayed = false))
                return this
            }
        }
        // A stale local first write may target a superseded snapshot. Preserve
        // it separately from the newly confirmed chain; never reattribute it.
        if (hasEvidence && snapshot != receipt.snapshot) return copy(latest = receipt)
        return copy(snapshot = receipt.snapshot, latest = receipt)
    }

    internal fun request(operationId: String): RecoveryLogRequest {
        require(pending == null && !draftConflict && (latest == null || latest.snapshot == snapshot))
        val d = editDraft()
        require(d.timer == null && d.notes.length <= 10000 && d.activities.map { it.componentKey } == snapshot.activities.map { it.componentKey })
        val entries = d.activities.map { entry ->
            val seconds = d.capturedSeconds[entry.componentKey]
            require(seconds == null || entry.performed) { "Choose an outcome for the timed activity or clear its duration." }
            entry.copy(actualDurationSeconds = seconds ?: entry.actualDurationSeconds)
        }
        require(entries.all { it.valid() })
        return RecoveryLogRequest(1, snapshot.occurrenceKey, snapshot.snapshotHash, snapshot.date, d.baseVersion,
            operationId, entries, d.notes)
    }
}

@Serializable
data class RecoveryDayCache(val rest: V2RestDay?, val assignments: List<RecoveryAssignment>)

data class RecoveryDayState(
    val rest: V2RestDay? = null,
    val entries: List<RecoveryEvidence> = emptyList(),
    val assignments: List<RecoveryAssignment> = emptyList(),
) {
    internal fun isCurrent(entry: RecoveryEvidence) =
        assignments.any { entry.snapshot.matches(it, entry.snapshot.date) }
}

// Two namespaces in the existing account-scoped Room journal. Recovery
// snapshots and evidence are not workout rows. Transactions make staging,
// acknowledgement and receipt merging atomic, without replacing a queued op.
internal class RecoveryRepository(private val db: ScheduleDatabase, private val api: PaideuoApi) {
    private val dao = db.logWrites()
    private val kind = "recovery-evidence"
    private val dayKind = "recovery-day"

    private suspend fun read(account: ExecutionAccount, key: String) =
        dao.read(account.origin, account.ownerId, kind, key)?.let { apiJson.decodeFromString<RecoveryEvidence>(it.payload) }

    private suspend fun put(account: ExecutionAccount, entry: RecoveryEvidence) {
        dao.put(PendingLogWrite(account.origin, account.ownerId, kind, entry.snapshot.occurrenceKey,
            apiJson.encodeToString(entry), System.currentTimeMillis()))
    }

    suspend fun day(day: ScheduleDay): RecoveryDayState = db.withTransaction {
        val cached = dao.read(day.origin, day.ownerId, dayKind, day.date)?.let {
            apiJson.decodeFromString<RecoveryDayCache>(it.payload)
        }
        val entries = dao.records(day.origin, day.ownerId, kind).map {
            apiJson.decodeFromString<RecoveryEvidence>(it.payload)
        }.filter {
            (it.snapshot.date == day.date && it.hasEvidence) || it.latest?.date == day.date ||
                cached?.assignments.orEmpty().any { assignment ->
                    it.snapshot.matches(assignment, day.date) ||
                        (it.hasEvidence && it.snapshot.occurrenceKey == assignment.occurrenceKey)
                }
        }
        RecoveryDayState(cached?.rest, entries, cached?.assignments.orEmpty())
    }

    suspend fun cacheDay(day: ScheduleDay, rest: V2RestDay?, assignments: List<RecoveryAssignment>) {
        require(rest == null || rest.date == day.date)
        require(assignments.all { it.state == "assigned" && it.valid() } && assignments.map { it.occurrenceKey }.distinct().size == assignments.size)
        dao.put(PendingLogWrite(day.origin, day.ownerId, dayKind, day.date,
            apiJson.encodeToString(RecoveryDayCache(rest, assignments)), System.currentTimeMillis()))
    }

    suspend fun cacheReceipt(account: ExecutionAccount, receipt: RecoveryLogReceipt) = db.withTransaction {
        require(receipt.valid())
        val entry = read(account, receipt.occurrenceKey) ?: RecoveryEvidence(receipt.snapshot)
        put(account, entry.merge(receipt))
    }

    suspend fun refresh(day: ScheduleDay, token: String, rest: V2RestDay?, assignments: List<RecoveryAssignment>) {
        val account = ExecutionAccount(day.origin, day.ownerId)
        cacheDay(day, rest, assignments)
        val result = api.recoveryLogs(token, day.date, day.date)
        require(result.start == day.date && result.end == day.date &&
            result.logs.all { it.date == day.date && it.valid() } &&
            result.logs.map { it.occurrenceKey }.distinct().size == result.logs.size)
        result.logs.forEach { cacheReceipt(account, it) }
        for (assignment in assignments) {
            val key = checkNotNull(assignment.occurrenceKey)
            val snapshot = api.scheduleRecovery(token, key, day.date, checkNotNull(assignment.snapshotHash))
            require(snapshot.matches(assignment, day.date))
            val receipt = api.recoveryLog(token, key).verified(key)
            cacheSnapshot(account, snapshot, receipt)
        }
    }

    internal suspend fun cacheSnapshot(account: ExecutionAccount, snapshot: RecoverySnapshot, receipt: RecoveryLogReceipt?) = db.withTransaction {
        require(snapshot.evidenceValid())
        require(receipt == null || receipt.occurrenceKey == snapshot.occurrenceKey)
        val existing = read(account, snapshot.occurrenceKey)
        val next = if (receipt != null) (existing ?: RecoveryEvidence(receipt.snapshot)).merge(receipt)
            else if (existing?.hasEvidence == true) existing else RecoveryEvidence(snapshot)
        put(account, next)
    }

    suspend fun edit(account: ExecutionAccount, key: String, change: (RecoveryDraft) -> RecoveryDraft) = db.withTransaction {
        val entry = checkNotNull(read(account, key))
        require(entry.pending == null && !entry.draftConflict && (entry.latest == null || entry.latest.snapshot == entry.snapshot))
        put(account, entry.copy(draft = change(entry.editDraft())))
    }

    suspend fun stage(account: ExecutionAccount, key: String) = db.withTransaction {
        val entry = checkNotNull(read(account, key))
        if (entry.pending != null) return@withTransaction
        val day = day(ScheduleDay(account.origin, account.ownerId, entry.snapshot.date))
        require(entry.latest != null || day.isCurrent(entry)) { "The saved prescription is no longer assigned." }
        put(account, entry.copy(draft = entry.editDraft(), pending = entry.request(UUID.randomUUID().toString()), rejected = false))
    }

    suspend fun discard(account: ExecutionAccount, key: String) = db.withTransaction {
        val entry = checkNotNull(read(account, key))
        require(entry.pending == null || entry.rejected)
        put(account, RecoveryEvidence(entry.latest?.snapshot ?: entry.snapshot, entry.latest))
    }

    suspend fun retry(account: ExecutionAccount, token: String, key: String) {
        val entry = read(account, key) ?: return
        val request = entry.pending?.takeUnless { entry.rejected } ?: return
        try {
            val receipt = api.saveRecoveryLog(token, request)
            require(receipt.acknowledges(request, entry.snapshot)) { "Recovery receipt does not match the saved operation." }
            db.withTransaction {
                val current = checkNotNull(read(account, key))
                require(current.pending == request)
                put(account, current.merge(receipt).copy(draft = null, pending = null, rejected = false))
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: HttpException) {
            if (error.code() in listOf(400, 404, 409, 413, 422)) {
                db.withTransaction {
                    val current = checkNotNull(read(account, key))
                    if (current.pending == request) put(account, current.copy(rejected = true))
                }
                // A conflict needs the actual server revision, not a guessed
                // version or automatic replay against a different snapshot.
                if (error.code() == 409) {
                    api.recoveryLog(token, key).verified(key)?.let { cacheReceipt(account, it) }
                }
            }
            throw error
        }
    }

    suspend fun pending(account: ExecutionAccount): List<String> =
        dao.records(account.origin, account.ownerId, kind).map { apiJson.decodeFromString<RecoveryEvidence>(it.payload) }
            .filter { it.pending != null && !it.rejected }.map { it.snapshot.occurrenceKey }
}
