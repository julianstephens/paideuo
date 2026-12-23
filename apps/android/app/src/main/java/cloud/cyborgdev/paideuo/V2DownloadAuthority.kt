package cloud.cyborgdev.paideuo

import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.Query
import androidx.room.Update
import androidx.room.migration.Migration
import androidx.room.withTransaction
import androidx.sqlite.db.SupportSQLiteDatabase
import cloud.cyborgdev.paideuo.contracts.models.V2DownloadReleaseReceipt
import cloud.cyborgdev.paideuo.contracts.models.V2DownloadReleaseRequest
import cloud.cyborgdev.paideuo.contracts.models.V2DownloadReceipt
import cloud.cyborgdev.paideuo.contracts.models.V2DownloadRequest
import java.security.MessageDigest

@Entity(
    primaryKeys = ["origin", "ownerId", "programId", "deviceKey", "executionId", "publicationVersion", "snapshotHash"],
)
data class V2DownloadAuthorityRecord(
    val origin: String,
    val ownerId: String,
    val programId: String,
    val deviceKey: String,
    val executionId: String,
    val publicationVersion: Long,
    val snapshotHash: String,
    val downloadOperationId: String,
    val state: String,
    val downloadSequence: Long? = null,
    val downloadReceiptId: String? = null,
    val releaseOperationId: String? = null,
    val releaseReceiptId: String? = null,
)

@Dao
interface V2DownloadAuthorityDao {
    @Query("""
        SELECT * FROM V2DownloadAuthorityRecord
        WHERE origin = :origin AND ownerId = :owner AND programId = :program
        AND deviceKey = :device AND executionId = :execution
        ORDER BY publicationVersion DESC LIMIT 1
    """)
    suspend fun latest(origin: String, owner: String, program: String, device: String, execution: String): V2DownloadAuthorityRecord?

    @Query("SELECT * FROM V2DownloadAuthorityRecord WHERE origin = :origin AND ownerId = :owner ORDER BY programId, executionId, publicationVersion")
    suspend fun account(origin: String, owner: String): List<V2DownloadAuthorityRecord>

    @Query("DELETE FROM V2DownloadAuthorityRecord WHERE origin = :origin AND ownerId = :owner")
    suspend fun clearAccount(origin: String, owner: String)

    @Insert
    suspend fun insert(record: V2DownloadAuthorityRecord)

    @Update
    suspend fun update(record: V2DownloadAuthorityRecord)
}

val SCHEDULE_MIGRATION_10_11 = object : Migration(10, 11) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS V2DownloadAuthorityRecord (
                origin TEXT NOT NULL, ownerId TEXT NOT NULL, programId TEXT NOT NULL,
                deviceKey TEXT NOT NULL, executionId TEXT NOT NULL,
                publicationVersion INTEGER NOT NULL, snapshotHash TEXT NOT NULL,
                downloadOperationId TEXT NOT NULL, state TEXT NOT NULL,
                downloadSequence INTEGER, downloadReceiptId TEXT,
                releaseOperationId TEXT, releaseReceiptId TEXT,
                PRIMARY KEY(origin, ownerId, programId, deviceKey, executionId, publicationVersion, snapshotHash)
            )
        """.trimIndent())
    }
}

private fun v2DownloadOperation(prefix: String, fields: List<String>): String =
    prefix + ":" + MessageDigest.getInstance("SHA-256")
        .digest(fields.joinToString("\u0000").toByteArray(Charsets.UTF_8))
        .joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }

data class V2CacheConflict(
    val executionId: String,
    val date: String,
    val code: String,
    val message: String,
)

data class V2CacheReconciliation(
    val workouts: List<CachedWorkout>,
    val conflicts: List<V2CacheConflict>,
)

internal class V2DownloadAuthorityRepository(
    private val database: ScheduleDatabase,
    private val api: PaideuoApi,
    private val identity: V2InstallationIdentity,
) {
    private val dao = database.v2DownloadAuthority()

    suspend fun acknowledgeDownload(
        account: ExecutionAccount,
        token: String,
        binding: V2RuntimeBinding,
    ): V2DownloadAuthorityRecord = database.withTransaction {
        val published = binding.published
        val deviceKey = identity.deviceKey()
        val version = published.revision.toLong()
        val snapshotHash = binding.seal.snapshotHash
        val existing = dao.latest(account.origin, account.ownerId, published.programId, deviceKey, published.executionId)
            ?.takeIf { it.publicationVersion == version && it.snapshotHash == snapshotHash }
        if (existing?.state == "downloaded") return@withTransaction existing
        val operationId = v2DownloadOperation(
            "download",
            listOf(
                account.origin,
                account.ownerId,
                published.programId,
                deviceKey,
                published.executionId,
                version.toString(),
                snapshotHash,
                existing?.releaseReceiptId.orEmpty(),
            ),
        )
        val pending = if (existing == null) {
            V2DownloadAuthorityRecord(
                account.origin, account.ownerId, published.programId, deviceKey,
                published.executionId, version, snapshotHash, operationId, "download-pending",
            ).also { dao.insert(it) }
        } else {
            require(existing.state == "released")
            existing.copy(
                downloadOperationId = operationId,
                state = "download-pending",
                releaseOperationId = null,
                releaseReceiptId = null,
            ).also { dao.update(it) }
        }
        require(pending.downloadOperationId == operationId)
        val receipt = api.v2RecordDownload(
            token,
            published.programId,
            V2DownloadRequest(operationId, deviceKey, published.executionId, version, snapshotHash),
        )
        verifyDownloadReceipt(pending, receipt)
        pending.copy(
            state = "downloaded",
            downloadSequence = receipt.sequence,
            downloadReceiptId = receipt.receiptId,
        ).also { dao.update(it) }
    }

    suspend fun releaseUnused(
        account: ExecutionAccount,
        token: String,
        programId: String,
        executionId: String,
    ): V2DownloadAuthorityRecord = database.withTransaction {
        val deviceKey = identity.deviceKey()
        val execution = database.executions().session(
            account.origin, account.ownerId, v2RuntimeSessionId(executionId),
        )
        check(execution == null) { "Finish or sync the local workout before releasing its download." }
        val pendingAttempts = database.v2Offline().attempts(account.origin, account.ownerId, programId)
            .filter { it.executionId == executionId && it.state != "acknowledged" }
        check(pendingAttempts.isEmpty()) { "Sync pending workout evidence before releasing its download." }
        val existing = requireNotNull(
            dao.latest(account.origin, account.ownerId, programId, deviceKey, executionId),
        ) { "This workout does not have durable downloaded authority." }
        if (existing.state == "released") return@withTransaction existing
        require(existing.state == "downloaded" && existing.downloadSequence != null)
        val operationId = existing.releaseOperationId ?: v2DownloadOperation(
            "release",
            listOf(existing.downloadOperationId, existing.downloadSequence.toString()),
        )
        val releasing = existing.copy(state = "release-pending", releaseOperationId = operationId)
        dao.update(releasing)
        val receipt = api.v2ReleaseDownload(
            token,
            programId,
            V2DownloadReleaseRequest(
                operationId,
                deviceKey,
                executionId,
                existing.publicationVersion,
                existing.snapshotHash,
                existing.downloadSequence,
            ),
        )
        verifyReleaseReceipt(releasing, receipt)
        releasing.copy(
            state = "released",
            downloadSequence = receipt.sequence,
            releaseReceiptId = receipt.receiptId,
        ).also { dao.update(it) }
    }

    suspend fun reconcileRefresh(
        account: ExecutionAccount,
        day: ScheduleDay,
        incoming: List<CachedWorkout>,
    ): V2CacheReconciliation = database.withTransaction {
        val existing = database.workouts().readV2Account(account.origin, account.ownerId)
        val executions = database.executions().accountV2(account.origin, account.ownerId)
        val attempts = database.v2Offline().accountAttempts(account.origin, account.ownerId)
        val authority = dao.account(account.origin, account.ownerId)
        val incomingV2 = incoming.filter { it.sessionId.startsWith("v2-runtime:") }
        val incomingByExecution = incomingV2.associateBy { it.sessionId }
        val existingByExecution = existing.associateBy { it.sessionId }
        val protectedExecutionIds = executions.map { it.sessionId }.toSet() +
            attempts.filter { it.state != "acknowledged" }
                .map { v2RuntimeSessionId(it.executionId) }
        val conflicts = mutableListOf<V2CacheConflict>()
        val accepted = incoming.toMutableList()
        for ((sessionId, next) in incomingByExecution) {
            val previous = existingByExecution[sessionId] ?: continue
            if (previous.v2BindingJson == next.v2BindingJson && previous.date == next.date) continue
            val executionId = sessionId.removePrefix("v2-runtime:")
            if (sessionId in protectedExecutionIds) {
                accepted.removeAll { it.sessionId == sessionId }
                conflicts += V2CacheConflict(
                    executionId,
                    previous.date,
                    "local_execution_protected",
                    "The original workout is saved on this device and cannot be replaced by the revised schedule.",
                )
                continue
            }
            val released = authority
                .filter { it.executionId == executionId }
                .maxByOrNull { it.publicationVersion }
                ?.state == "released"
            if (previous.v2BindingJson != next.v2BindingJson && !released) {
                accepted.removeAll { it.sessionId == sessionId }
                conflicts += V2CacheConflict(
                    executionId,
                    previous.date,
                    "download_not_released",
                    "Release the unused downloaded workout before accepting its revised prescription.",
                )
                continue
            }
            if (previous.date != next.date) {
                database.workouts().deleteV2BySession(account.origin, account.ownerId, sessionId)
            }
        }
        for (previous in existing.filter { it.date == day.date }) {
            if (!previous.sessionId.startsWith("v2-runtime:")) continue
            if (incomingByExecution.containsKey(previous.sessionId)) continue
            if (previous.sessionId in protectedExecutionIds) {
                accepted += previous
                continue
            }
            val executionId = previous.sessionId.removePrefix("v2-runtime:")
            val state = authority
                .filter { it.executionId == executionId }
                .maxByOrNull { it.publicationVersion }
                ?.state
            if (state == "downloaded") {
                accepted += previous
                conflicts += V2CacheConflict(
                    executionId,
                    previous.date,
                    "download_not_released",
                    "This date changed, but the downloaded workout has not been released on this device.",
                )
            }
        }
        V2CacheReconciliation(accepted.distinctBy { it.sessionId }, conflicts.distinctBy { it.executionId to it.code })
    }

    suspend fun accountRecords(account: ExecutionAccount) =
        dao.account(account.origin, account.ownerId)

    suspend fun clearAccount(origin: String, owner: String) = dao.clearAccount(origin, owner)
}

private fun verifyDownloadReceipt(record: V2DownloadAuthorityRecord, receipt: V2DownloadReceipt) {
    require(receipt.status == V2DownloadReceipt.Status.downloaded)
    require(receipt.operationId == record.downloadOperationId)
    require(receipt.deviceKey == record.deviceKey && receipt.executionId == record.executionId)
    require(receipt.publicationVersion == record.publicationVersion && receipt.snapshotHash == record.snapshotHash)
    require(receipt.sequence > 0 && receipt.receiptId.isNotBlank())
}

private fun verifyReleaseReceipt(record: V2DownloadAuthorityRecord, receipt: V2DownloadReleaseReceipt) {
    require(receipt.operationId == record.releaseOperationId)
    require(receipt.deviceKey == record.deviceKey && receipt.executionId == record.executionId)
    require(receipt.publicationVersion == record.publicationVersion && receipt.snapshotHash == record.snapshotHash)
    require(receipt.sequence == checkNotNull(record.downloadSequence) + 1 && receipt.receiptId.isNotBlank())
}
