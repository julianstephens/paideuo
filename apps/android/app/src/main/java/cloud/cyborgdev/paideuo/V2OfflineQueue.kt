package cloud.cyborgdev.paideuo

import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.Query
import androidx.room.Update
import androidx.room.withTransaction
import kotlinx.serialization.encodeToString
import kotlinx.serialization.decodeFromString
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

/**
 * V2-only durable attempt journal. Runtime drafts use explicitly prefixed
 * local WorkoutExecution identities; never submit them through V1 WorkoutSync.
 *
 * Acknowledged evidence remains on device for audit; nothing deletes it.
 */
@Entity(
    primaryKeys = ["origin", "ownerId", "programId", "executionId", "attemptId"],
    indices = [Index(value = ["origin", "ownerId", "programId", "operationId"], unique = true)],
)
data class V2OfflineAttempt(
    val origin: String,
    val ownerId: String,
    val programId: String,
    val executionId: String,
    val attemptId: String,
    val operationId: String,
    val payloadJson: String,
    val state: String = "pending",
    val receiptId: String? = null,
    val createdAtMs: Long,
)

/** Snapshot of a queue report. A failed network request reuses this exact sequence. */
@Entity(primaryKeys = ["origin", "ownerId", "programId", "deviceKey", "sequence"])
data class V2OfflineQueueReport(
    val origin: String,
    val ownerId: String,
    val programId: String,
    val deviceKey: String,
    val sequence: Int,
    val operationId: String,
    val publicationHash: String,
    val payloadJson: String,
    val receiptId: String? = null,
)

@Dao
interface V2OfflineDao {
    @Query("SELECT * FROM V2OfflineAttempt WHERE origin = :origin AND ownerId = :owner ORDER BY programId, executionId, attemptId")
    suspend fun accountAttempts(origin: String, owner: String): List<V2OfflineAttempt>

    @Query("SELECT * FROM V2OfflineQueueReport WHERE origin = :origin AND ownerId = :owner ORDER BY programId, deviceKey, sequence")
    suspend fun accountReports(origin: String, owner: String): List<V2OfflineQueueReport>

    @Query("SELECT * FROM WorkoutExecution WHERE origin = :origin AND ownerId = :owner AND sessionId NOT LIKE 'v2-runtime:%' ORDER BY id")
    suspend fun accountLegacyWorkouts(origin: String, owner: String): List<WorkoutExecution>

    @Query("""
        SELECT COUNT(*) FROM PendingMeasurement JOIN WorkoutExecution
        ON WorkoutExecution.id = PendingMeasurement.executionId
        WHERE origin = :origin AND ownerId = :owner AND WorkoutExecution.sessionId NOT LIKE 'v2-runtime:%' AND PendingMeasurement.pending = 1
    """)
    suspend fun pendingLegacyMeasurements(origin: String, owner: String): Int

    @Query("SELECT COUNT(*) FROM PendingNutritionWrite WHERE origin = :origin AND ownerId = :owner AND acknowledged = 0")
    suspend fun pendingNutritionWrites(origin: String, owner: String): Int

    @Query("SELECT COUNT(*) FROM PendingLogWrite WHERE origin = :origin AND ownerId = :owner")
    suspend fun retainedLogWrites(origin: String, owner: String): Int

    @Query("""
        SELECT * FROM V2OfflineAttempt
        WHERE origin = :origin AND ownerId = :owner AND programId = :program
        ORDER BY executionId, attemptId
    """)
    suspend fun attempts(origin: String, owner: String, program: String): List<V2OfflineAttempt>

    @Query("""
        SELECT * FROM V2OfflineAttempt
        WHERE origin = :origin AND ownerId = :owner AND programId = :program
        AND executionId = :execution AND attemptId = :attempt
    """)
    suspend fun attempt(origin: String, owner: String, program: String, execution: String, attempt: String): V2OfflineAttempt?

    @Query("""
        SELECT * FROM V2OfflineAttempt
        WHERE origin = :origin AND ownerId = :owner AND programId = :program
        AND operationId = :operation
    """)
    suspend fun operation(origin: String, owner: String, program: String, operation: String): V2OfflineAttempt?

    @Insert
    suspend fun insert(attempt: V2OfflineAttempt)

    @Update
    suspend fun update(attempt: V2OfflineAttempt)

    @Query("""
        SELECT * FROM V2OfflineQueueReport
        WHERE origin = :origin AND ownerId = :owner AND programId = :program AND deviceKey = :device
        ORDER BY sequence DESC LIMIT 1
    """)
    suspend fun latestReport(origin: String, owner: String, program: String, device: String): V2OfflineQueueReport?

    @Insert
    suspend fun insert(report: V2OfflineQueueReport)

    @Update
    suspend fun update(report: V2OfflineQueueReport)
}

/** Separate schema, strictly additive to the existing version-8 V1 database. */
val SCHEDULE_MIGRATION_8_9 = object : Migration(8, 9) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS V2OfflineAttempt (
                origin TEXT NOT NULL, ownerId TEXT NOT NULL, programId TEXT NOT NULL,
                executionId TEXT NOT NULL, attemptId TEXT NOT NULL, operationId TEXT NOT NULL,
                payloadJson TEXT NOT NULL, state TEXT NOT NULL, receiptId TEXT,
                createdAtMs INTEGER NOT NULL,
                PRIMARY KEY (origin, ownerId, programId, executionId, attemptId)
            )
        """.trimIndent())
        db.execSQL("""
            CREATE UNIQUE INDEX IF NOT EXISTS index_V2OfflineAttempt_origin_ownerId_programId_operationId
            ON V2OfflineAttempt (origin, ownerId, programId, operationId)
        """.trimIndent())
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS V2OfflineQueueReport (
                origin TEXT NOT NULL, ownerId TEXT NOT NULL, programId TEXT NOT NULL,
                deviceKey TEXT NOT NULL, sequence INTEGER NOT NULL,
                operationId TEXT NOT NULL, publicationHash TEXT NOT NULL,
                payloadJson TEXT NOT NULL, receiptId TEXT,
                PRIMARY KEY (origin, ownerId, programId, deviceKey, sequence)
            )
        """.trimIndent())
    }
}

/**
 * Local storage and deterministic snapshot construction. The ordinary runtime
 * and isolated debug rehearsal use separate namespaces and transports.
 */
class V2OfflineRepository(private val database: ScheduleDatabase) {
    private val dao = database.v2Offline()

    suspend fun stage(
        account: ExecutionAccount,
        published: V2PublishedExecution,
        attempt: V2CompletionAttempt,
        createdAtMs: Long,
    ): V2OfflineAttempt = database.withTransaction {
        verifyV2CompletionAttempt(attempt, published)
        val prior = dao.attempt(account.origin, account.ownerId, attempt.programId,
            attempt.executionId, attempt.attemptId)
        val encoded = apiJson.encodeToString(attempt)
        if (prior != null) {
            require(prior.payloadJson == encoded && prior.operationId == attempt.operationId) {
                "A previously recorded offline attempt cannot be overwritten."
            }
            return@withTransaction prior
        }
        require(dao.operation(account.origin, account.ownerId, attempt.programId,
            attempt.operationId) == null) {
            "An offline operation ID already belongs to another attempt."
        }
        V2OfflineAttempt(
            account.origin, account.ownerId, attempt.programId, attempt.executionId,
            attempt.attemptId, attempt.operationId, encoded, createdAtMs = createdAtMs,
        ).also { dao.insert(it) }
    }

    suspend fun pending(account: ExecutionAccount, programId: String): List<V2OfflineAttempt> =
        dao.attempts(account.origin, account.ownerId, programId).filter { it.state == "pending" }

    /**
     * Direct receipt transition. The explicit parity drainer also verifies
     * durable receipt evidence and compares the original local snapshot.
     * Neither path deletes evidence.
     */
    suspend fun acknowledge(
        account: ExecutionAccount, published: V2PublishedExecution,
        attemptId: String, ack: V2CompletionAck,
    ): V2OfflineAttempt = database.withTransaction {
        val original = checkNotNull(dao.attempt(
            account.origin, account.ownerId, published.programId,
            published.executionId, attemptId)) { "Offline workout attempt not found." }
        val payload = apiJson.decodeFromString<V2CompletionAttempt>(original.payloadJson)
        require(verifyV2CompletionAck(payload, ack, published) ==
            V2AttemptAckDecision.SAFE_TO_MARK_SYNCED) {
            "The server has not acknowledged all workout result evidence."
        }
        if (original.state == "acknowledged") {
            require(original.receiptId == ack.receiptId) {
                "A previously acknowledged workout receipt cannot be replaced."
            }
            return@withTransaction original
        }
        check(original.state == "pending")
        original.copy(state = "acknowledged", receiptId = ack.receiptId)
            .also { dao.update(it) }
    }

    private fun checkedObservation(previous: V2OfflineQueueReport, deviceKey: String): V2DeviceQueueObservation {
        val existing = apiJson.decodeFromString<V2DeviceQueueObservation>(previous.payloadJson)
        verifyV2DeviceReport(existing)
        require(existing.deviceKey == deviceKey && existing.sequence == previous.sequence &&
            existing.operationId == previous.operationId && existing.publicationHash == previous.publicationHash &&
            storedV2ReportJson(previous.payloadJson) ==
                storedV2ReportJson(apiJson.encodeToString(existing))) {
            "Saved queue report requires reconciliation."
        }
        return existing
    }

    suspend fun savedObservation(
        account: ExecutionAccount, programId: String, deviceKey: String,
    ): V2DeviceQueueObservation? = database.withTransaction {
        dao.latestReport(account.origin, account.ownerId, programId, deviceKey)
            ?.let { checkedObservation(it, deviceKey) }
    }

    suspend fun prepareObservation(
        account: ExecutionAccount, programId: String, deviceKey: String,
        publicationHash: String, operationId: String,
    ): V2DeviceQueueObservation = database.withTransaction {
        val previous = dao.latestReport(account.origin, account.ownerId, programId, deviceKey)
        if (previous != null && previous.receiptId == null) {
            val existing = checkedObservation(previous, deviceKey)
            // Replay the originally persisted request, even after the
            // publication changes. The backend accepts only a previously
            // receipted exact stale request, never a new stale observation.
            return@withTransaction existing
        }
        val pending = dao.attempts(account.origin, account.ownerId, programId)
            .filter { it.state == "pending" }
        require(pending.none { ':' in it.executionId }) {
            "Execution identity cannot be represented in the queue protocol."
        }
        val ids = pending.map { "${it.executionId}:${it.attemptId}" }.sorted()
        require(ids.distinct().size == ids.size) {
            "Ambiguous queue attempt identity requires reconciliation."
        }
        val report = V2DeviceQueueObservation(
            deviceKey = deviceKey, operationId = operationId,
            sequence = (previous?.sequence ?: 0) + 1,
            publicationHash = publicationHash, pendingAttemptIds = ids,
            pendingCount = ids.size, queueHash = v2QueueHash(ids),
        )
        verifyV2DeviceReport(report)
        dao.insert(V2OfflineQueueReport(
            account.origin, account.ownerId, programId, deviceKey,
            report.sequence, operationId, publicationHash,
            payloadJson = apiJson.encodeToString(report),
        ))
        report
    }

    suspend fun acknowledgeObservation(
        account: ExecutionAccount, programId: String, sent: V2DeviceQueueObservation,
        receipt: V2DeviceQueueReceipt,
    ) = database.withTransaction {
        verifyV2DeviceReceipt(sent, receipt)
        require(receipt.programId == programId)
        val saved = checkNotNull(dao.latestReport(
            account.origin, account.ownerId, programId, sent.deviceKey))
        require(saved.sequence == sent.sequence && saved.operationId == sent.operationId &&
            saved.publicationHash == sent.publicationHash &&
            storedV2ReportJson(saved.payloadJson) == storedV2ReportJson(apiJson.encodeToString(sent)))
        if (saved.receiptId != null) {
            require(saved.receiptId == receipt.receiptId)
            return@withTransaction
        }
        dao.update(saved.copy(receiptId = receipt.receiptId))
    }
}



