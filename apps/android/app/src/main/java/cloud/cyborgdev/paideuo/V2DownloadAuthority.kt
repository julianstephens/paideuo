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
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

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
        // A pre-authority cache is useful for reviewing prescriptions, not for
        // starting new offline executions. Existing execution journals are retained.
        db.execSQL("UPDATE CachedWorkout SET v2BindingJson = NULL WHERE sessionId LIKE 'v2-runtime:%'")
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
    private val transitions = Mutex()

    private suspend fun latest(account: ExecutionAccount, binding: V2RuntimeBinding) =
        dao.latest(account.origin, account.ownerId, binding.published.programId,
            identity.deviceKey(), binding.published.executionId)

    private fun V2DownloadAuthorityRecord.matches(binding: V2RuntimeBinding) =
        publicationVersion == binding.published.revision.toLong() && snapshotHash == binding.seal.snapshotHash

    // The exact receipt and creation of a local execution share a transaction
    // with the release preflight, so release cannot race a newly opened workout.
    suspend fun <T> withStartAuthority(account: ExecutionAccount, binding: V2RuntimeBinding, start: suspend () -> T): T =
        database.withTransaction {
            val record = latest(account, binding)
            check(record != null && record.matches(binding) && record.state == "downloaded" &&
                record.downloadSequence != null && !record.downloadReceiptId.isNullOrBlank()) {
                "Connect and download this exact workout before starting."
            }
            start()
        }

    suspend fun acknowledgeDownload(account: ExecutionAccount, token: String, binding: V2RuntimeBinding): V2DownloadAuthorityRecord =
        checkNotNull(download(account, token, binding, explicit = true)) {
            "This workout has an unresolved download or release. Refresh and try again."
        }

    suspend fun acknowledgeForRefresh(account: ExecutionAccount, token: String, binding: V2RuntimeBinding): Boolean =
        download(account, token, binding, explicit = false) != null

    private suspend fun download(account: ExecutionAccount, token: String, binding: V2RuntimeBinding, explicit: Boolean): V2DownloadAuthorityRecord? =
        transitions.withLock {
            val published = binding.published
            val deviceKey = identity.deviceKey()
            val version = published.revision.toLong()
            val snapshotHash = binding.seal.snapshotHash
            val pending = database.withTransaction {
                val previous = latest(account, binding)
                val existing = previous?.takeIf { it.matches(binding) }
                if (existing?.state == "downloaded") return@withTransaction existing
                if (existing?.state == "release-pending" || (!explicit && existing?.state == "released"))
                    return@withTransaction null
                // A different binding must not supersede an outstanding device claim.
                if (previous != null && existing == null && previous.state != "released")
                    return@withTransaction null
                // Never acquire a new prescription for an existing local attempt with a
                // different binding, including attempts made before schema 11.
                val local = database.executions().session(account.origin, account.ownerId,
                    v2RuntimeSessionId(published.executionId))
                if (local != null && local.progress.v2Runtime != binding) return@withTransaction null
                val retainedAttempt = database.v2Offline().attempts(account.origin, account.ownerId, published.programId)
                    .any { it.executionId == published.executionId }
                if (retainedAttempt && local == null) return@withTransaction null
                if (existing?.state == "download-pending") return@withTransaction existing
                val operationId = v2DownloadOperation("download", listOf(
                    account.origin, account.ownerId, published.programId, deviceKey,
                    published.executionId, version.toString(), snapshotHash, existing?.releaseReceiptId.orEmpty(),
                ))
                if (existing == null) {
                    V2DownloadAuthorityRecord(account.origin, account.ownerId, published.programId, deviceKey,
                        published.executionId, version, snapshotHash, operationId, "download-pending").also { dao.insert(it) }
                } else {
                    check(existing.state == "released")
                    existing.copy(downloadOperationId = operationId, state = "download-pending",
                        downloadSequence = null, downloadReceiptId = null, releaseOperationId = null,
                        releaseReceiptId = null).also { dao.update(it) }
                }
            } ?: return@withLock null
            if (pending.state == "downloaded") return@withLock pending
            // Persist the idempotency key before crossing the network boundary.
            val receipt = api.v2RecordDownload(token, published.programId,
                V2DownloadRequest(pending.downloadOperationId, deviceKey, published.executionId, version, snapshotHash))
            verifyDownloadReceipt(pending, receipt)
            database.withTransaction {
                check(latest(account, binding) == pending)
                pending.copy(state = "downloaded", downloadSequence = receipt.sequence,
                    downloadReceiptId = receipt.receiptId).also { dao.update(it) }
            }
        }

    suspend fun retryPendingReleases(account: ExecutionAccount, token: String) {
        dao.account(account.origin, account.ownerId)
            .filter { it.deviceKey == identity.deviceKey() && it.state == "release-pending" }
            .forEach { releaseUnused(account, token, it.programId, it.executionId) }
    }

    suspend fun releaseUnused(account: ExecutionAccount, token: String, programId: String, executionId: String, expected: V2RuntimeBinding? = null): V2DownloadAuthorityRecord =
        transitions.withLock {
            val deviceKey = identity.deviceKey()
            val releasing = database.withTransaction {
                val execution = database.executions().session(account.origin, account.ownerId, v2RuntimeSessionId(executionId))
                check(execution == null) { "Finish or sync the local workout before releasing its download." }
                check(database.v2Offline().attempts(account.origin, account.ownerId, programId)
                    .none { it.executionId == executionId }) {
                    "This workout has retained completion evidence and cannot be released."
                }
                val existing = requireNotNull(dao.latest(account.origin, account.ownerId, programId, deviceKey, executionId)) {
                    "This workout does not have durable downloaded authority."
                }
                check(expected == null || existing.matches(expected)) { "The downloaded prescription has changed. Refresh before releasing it." }
                if (existing.state == "released") return@withTransaction existing
                check(existing.state in listOf("downloaded", "release-pending") && existing.downloadSequence != null)
                val operationId = existing.releaseOperationId ?: v2DownloadOperation(
                    "release", listOf(existing.downloadOperationId, existing.downloadSequence.toString()),
                )
                // Durably revoke local startability before asking the server to release.
                database.workouts().clearV2BindingBySession(account.origin, account.ownerId, v2RuntimeSessionId(executionId))
                existing.copy(state = "release-pending", releaseOperationId = operationId).also { dao.update(it) }
            }
            if (releasing.state == "released") return@withLock releasing
            val receipt = api.v2ReleaseDownload(token, programId, V2DownloadReleaseRequest(
                checkNotNull(releasing.releaseOperationId), deviceKey, executionId, releasing.publicationVersion,
                releasing.snapshotHash, checkNotNull(releasing.downloadSequence),
            ))
            verifyReleaseReceipt(releasing, receipt)
            database.withTransaction {
                check(dao.latest(account.origin, account.ownerId, programId, deviceKey, executionId) == releasing)
                releasing.copy(state = "released", downloadSequence = receipt.sequence,
                    releaseReceiptId = receipt.receiptId).also { dao.update(it) }
            }
        }

    suspend fun reconcileRefresh(
        account: ExecutionAccount,
        day: ScheduleDay,
        incoming: List<CachedWorkout>,
        persist: Boolean = false,
    ): V2CacheReconciliation = database.withTransaction {
        val existing = database.workouts().readV2Account(account.origin, account.ownerId)
        val executions = database.executions().accountV2(account.origin, account.ownerId)
        val attempts = database.v2Offline().accountAttempts(account.origin, account.ownerId)
        val authority = dao.account(account.origin, account.ownerId).filter { it.deviceKey == identity.deviceKey() }
        fun previousClaim(workout: CachedWorkout): V2DownloadAuthorityRecord? {
            val revision = workout.revision?.split(":") ?: return null
            if (revision.size != 3 || revision[0] != "v2-runtime") return null
            return authority.singleOrNull { it.programId == revision[1] &&
                it.executionId == workout.sessionId.removePrefix("v2-runtime:") && it.snapshotHash == revision[2] }
        }
        require(incoming.all { it.origin == account.origin && it.ownerId == account.ownerId && it.date == day.date })
        require(incoming.map { it.sessionId }.distinct().size == incoming.size) { "Duplicate incoming schedule identity." }
        val incomingV2 = incoming.filter { it.sessionId.startsWith("v2-runtime:") }
        val incomingByExecution = incomingV2.associateBy { it.sessionId }
        val existingByExecution = existing.associateBy { it.sessionId }
        val protectedExecutionIds = executions.map { it.sessionId }.toSet() +
            attempts.map { v2RuntimeSessionId(it.executionId) } +
            existing.filter { it.status == "completed" }.map { it.sessionId }
        val conflicts = mutableListOf<V2CacheConflict>()
        val accepted = incoming.toMutableList()
        for ((sessionId, next) in incomingByExecution) {
            val previous = existingByExecution[sessionId] ?: continue
            if (previous.revision == next.revision && previous.date == next.date &&
                !(previous.status == "completed" && next.status != "completed")) continue
            val executionId = sessionId.removePrefix("v2-runtime:")
            if (sessionId in protectedExecutionIds) {
                accepted.removeAll { it.sessionId == sessionId }
                if (previous.date == day.date) accepted += previous
                conflicts += V2CacheConflict(
                    executionId,
                    previous.date,
                    "local_execution_protected",
                    "The original workout is saved on this device and cannot be replaced by the revised schedule.",
                )
                continue
            }
            val previousState = previousClaim(previous)?.state
            if (previous.revision != next.revision && previousState != null && previousState != "released") {
                accepted.removeAll { it.sessionId == sessionId }
                if (previous.date == day.date) accepted += previous
                conflicts += V2CacheConflict(
                    executionId,
                    previous.date,
                    "download_not_released",
                    "Release the unused downloaded workout before accepting its revised prescription.",
                )
                continue
            }
            if (persist && previous.date != next.date) {
                database.workouts().deleteV2BySession(account.origin, account.ownerId, sessionId)
            }
        }
        for (previous in existing.filter { it.date == day.date }) {
            if (!previous.sessionId.startsWith("v2-runtime:")) continue
            if (incomingByExecution.containsKey(previous.sessionId)) continue
            if (previous.sessionId in protectedExecutionIds) {
                accepted += previous
                conflicts += V2CacheConflict(
                    previous.sessionId.removePrefix("v2-runtime:"), previous.date,
                    "local_execution_protected", "Retained workout evidence is absent from the refreshed schedule."
                )
                continue
            }
            val executionId = previous.sessionId.removePrefix("v2-runtime:")
            val state = previousClaim(previous)?.state
            if (state in listOf("downloaded", "download-pending", "release-pending")) {
                accepted += previous
                conflicts += V2CacheConflict(
                    executionId,
                    previous.date,
                    "download_not_released",
                    "This date changed, but the downloaded workout has not been released on this device.",
                )
            }
        }
        val safe = accepted.distinctBy { it.sessionId }.map { workout ->
            if (workout.v2BindingJson != null && workout.status == "planned" &&
                previousClaim(workout)?.state != "downloaded")
                workout.copy(v2BindingJson = null)
            else workout
        }
        if (persist) database.workouts().replaceDay(day, safe)
        V2CacheReconciliation(safe, conflicts.distinctBy { it.executionId to it.code })
    }

    suspend fun accountRecords(account: ExecutionAccount) =
        dao.account(account.origin, account.ownerId)

}

private fun verifyDownloadReceipt(record: V2DownloadAuthorityRecord, receipt: V2DownloadReceipt) {
    require(receipt.status == V2DownloadReceipt.Status.downloaded)
    require(receipt.operationId == record.downloadOperationId)
    require(receipt.deviceKey == record.deviceKey && receipt.executionId == record.executionId)
    require(receipt.publicationVersion == record.publicationVersion && receipt.snapshotHash == record.snapshotHash)
    require(receipt.sequence > 0 && receipt.receiptId.isNotBlank())
}

private fun verifyReleaseReceipt(record: V2DownloadAuthorityRecord, receipt: V2DownloadReleaseReceipt) {
    require(receipt.status == V2DownloadReleaseReceipt.Status.released)
    require(receipt.operationId == record.releaseOperationId)
    require(receipt.deviceKey == record.deviceKey && receipt.executionId == record.executionId)
    require(receipt.publicationVersion == record.publicationVersion && receipt.snapshotHash == record.snapshotHash)
    require(receipt.sequence == checkNotNull(record.downloadSequence) + 1 && receipt.receiptId.isNotBlank())
}

