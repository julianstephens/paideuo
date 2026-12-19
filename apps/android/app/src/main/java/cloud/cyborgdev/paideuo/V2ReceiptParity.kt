package cloud.cyborgdev.paideuo

import androidx.room.withTransaction
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

@Serializable
data class V2ReceiptParityAttempt(
    val executionId: String, val attemptId: String, val operationId: String,
    val localState: String, val localReceiptId: String?, val payload: JsonObject?,
)

@Serializable
data class V2ReceiptParityReport(
    val deviceKey: String, val sequence: Int, val operationId: String,
    val localReceiptId: String?, val payload: JsonObject?,
)

@Serializable
data class V2ReceiptParityRequest(
    val schemaVersion: Int, val kind: String,
    val entries: List<V2ReceiptParityAttempt>, val reports: List<V2ReceiptParityReport>,
)

@Serializable
data class V2ReceiptParityAttemptResult(
    val executionId: String, val attemptId: String, val operationId: String,
    val localState: String, val status: String, val serverReceiptId: String?,
)

@Serializable
data class V2ReceiptParityReportResult(
    val deviceKey: String, val sequence: Int, val operationId: String,
    val status: String, val serverReceiptId: String?,
)

@Serializable
data class V2ReceiptParityPreview(
    val schemaVersion: Int, val kind: String, val programId: String, val ownerId: String,
    val results: List<V2ReceiptParityAttemptResult>,
    val reportResults: List<V2ReceiptParityReportResult>,
    val serverReceiptCount: Int, val unverifiableServerReceiptCount: Int,
    val serverReceiptsNotRepresentedCount: Int,
    val serverReportCount: Int, val unverifiableServerReportCount: Int,
    val serverReportsNotRepresentedCount: Int,
    val ready: Boolean, val executionEnabled: Boolean, val completionEnabled: Boolean,
    val enrolledDeviceSetVerified: Boolean, val offlineSyncAuthority: String,
)

private val nonmatchingStatuses = setOf(
    "missing_server_receipt", "invalid_local_evidence", "conflicting_receipt_identity",
    "unverifiable_server_receipt", "conflicting_attempt_evidence", "conflicting_local_receipt",
)

private fun checkMatch(
    status: String, receiptId: String?, localReceiptId: String?, pending: Boolean,
) {
    when (status) {
        "matched_pending" -> require(pending && localReceiptId == null && !receiptId.isNullOrBlank())
        "matched_acknowledged" -> require(!pending && !localReceiptId.isNullOrBlank() &&
            localReceiptId == receiptId)
        else -> require(status in nonmatchingStatuses && receiptId == null)
    }
}

internal fun verifyV2ReceiptParity(
    account: ExecutionAccount, programId: String, request: V2ReceiptParityRequest,
    preview: V2ReceiptParityPreview,
) {
    require(preview.schemaVersion == 2 && preview.kind == "v2_receipt_parity_preview")
    require(preview.ownerId == account.ownerId && preview.programId == programId)
    require(!preview.ready && !preview.executionEnabled && !preview.completionEnabled &&
        !preview.enrolledDeviceSetVerified && preview.offlineSyncAuthority == "unverified")
    require(preview.serverReceiptCount >= 0 &&
        preview.unverifiableServerReceiptCount in 0..preview.serverReceiptCount &&
        preview.serverReceiptsNotRepresentedCount in 0..preview.serverReceiptCount)
    require(preview.serverReportCount >= 0 &&
        preview.unverifiableServerReportCount in 0..preview.serverReportCount &&
        preview.serverReportsNotRepresentedCount in 0..preview.serverReportCount)
    require(request.entries.size == preview.results.size && request.reports.size == preview.reportResults.size)
    request.entries.zip(preview.results).forEach { (local, remote) ->
        require(local.executionId == remote.executionId && local.attemptId == remote.attemptId &&
            local.operationId == remote.operationId && local.localState == remote.localState)
        if (remote.status == "matched_acknowledged") require(local.localState == "acknowledged")
        if (remote.status.startsWith("matched_")) require(local.payload != null)
        checkMatch(remote.status,remote.serverReceiptId,local.localReceiptId,local.localState == "pending")
    }
    request.reports.zip(preview.reportResults).forEach { (local, remote) ->
        require(local.deviceKey == remote.deviceKey && local.sequence == remote.sequence &&
            local.operationId == remote.operationId)
        if (remote.status.startsWith("matched_")) require(local.payload != null)
        checkMatch(remote.status,remote.serverReceiptId,local.localReceiptId,local.localReceiptId == null)
    }
    val ids = preview.results.mapNotNull { it.serverReceiptId }
    val reports = preview.reportResults.mapNotNull { it.serverReceiptId }
    require(ids.distinct().size == ids.size && reports.distinct().size == reports.size)
    require(ids.size <= preview.serverReceiptCount - preview.unverifiableServerReceiptCount &&
        ids.size <= preview.serverReceiptCount - preview.serverReceiptsNotRepresentedCount)
    require(reports.size <= preview.serverReportCount - preview.unverifiableServerReportCount &&
        reports.size <= preview.serverReportCount - preview.serverReportsNotRepresentedCount)
}

private fun storedJson(raw: String): JsonObject? =
    try { apiJson.parseToJsonElement(raw) as? JsonObject } catch (_: IllegalArgumentException) { null }

/** Stored report serialization historically omitted these two DTO defaults.
 * Restore only absent protocol constants; never overwrite contradictory fields. */
internal fun storedV2ReportJson(raw: String): JsonObject? = storedJson(raw)?.let { payload ->
    JsonObject(mapOf("schemaVersion" to JsonPrimitive(2),
        "kind" to JsonPrimitive("v2_device_queue_observation")) + payload)
}

internal data class V2LocalParitySnapshot(
    val attempts: List<V2OfflineAttempt>,
    val reports: List<V2OfflineQueueReport>,
) {
    fun request(): V2ReceiptParityRequest {
        val entries = attempts.map { row ->
            V2ReceiptParityAttempt(row.executionId,row.attemptId,row.operationId,
                row.state,row.receiptId,storedJson(row.payloadJson))
        }
        val observations = reports.map { row ->
            val payload = storedV2ReportJson(row.payloadJson)
            // Column/payload inconsistency must not be silently acknowledged.
            V2ReceiptParityReport(row.deviceKey,row.sequence,row.operationId,row.receiptId,
                payload?.takeIf { it["publicationHash"] == JsonPrimitive(row.publicationHash) })
        }
        require(entries.size <= 100 && observations.size <= 1000) {
            "Journal exceeds parity preview limits; preserve evidence for reconciliation."
        }
        return V2ReceiptParityRequest(2,"v2_receipt_parity_request",entries,observations)
    }
}

internal suspend fun V2OfflineDao.paritySnapshot(account: ExecutionAccount, programId: String) =
    V2LocalParitySnapshot(attempts(account.origin,account.ownerId,programId),
        accountReports(account.origin,account.ownerId).filter { it.programId == programId })

/** All rows for one account/program read atomically; inspection never mutates. */
internal class V2ReceiptParityReader(
    private val database: ScheduleDatabase,
    api: PaideuoApi,
    private val compare: suspend (String, String, V2ReceiptParityRequest) -> V2ReceiptParityPreview = api::v2ReceiptParity,
) {
    suspend fun inspect(account: ExecutionAccount, programId: String, token: String): V2ReceiptParityPreview {
        require(programId.isNotBlank())
        val request = database.withTransaction {
            database.v2Offline().paritySnapshot(account,programId).request()
        }
        return compare(token,programId,request).also {
            verifyV2ReceiptParity(account,programId,request,it)
        }
    }
}

internal data class V2ReceiptDrainResult(
    val preview: V2ReceiptParityPreview,
    val newlyAcknowledgedAttempts: Int,
    val newlyAcknowledgedReports: Int,
    val safeToCutover: Boolean = false,
)

/**
 * Explicit, receipt-only drain. A fresh authenticated comparison travels with
 * the exact local snapshot; no caller can apply a previously displayed preview.
 * Network and database transactions are separate: any intervening local change
 * aborts the entire commit. No completion submission, deletion, reschedule,
 * report sequence advance, or permission to execute is part of this operation.
 */
internal class V2ReceiptDrainer(
    private val database: ScheduleDatabase,
    api: PaideuoApi,
    private val compare: suspend (String, String, V2ReceiptParityRequest) -> V2ReceiptParityPreview = api::v2ReceiptParity,
) {
    suspend fun reconcile(account: ExecutionAccount, programId: String, token: String): V2ReceiptDrainResult {
        require(programId.isNotBlank())
        val snapshot = database.withTransaction {
            database.v2Offline().paritySnapshot(account,programId)
        }
        val request = snapshot.request()
        val preview = compare(token,programId,request)
        verifyV2ReceiptParity(account,programId,request,preview)
        return database.withTransaction {
            val dao = database.v2Offline()
            check(dao.paritySnapshot(account,programId) == snapshot) {
                "Offline journal changed during reconciliation; retry with a fresh comparison."
            }
            var attempts = 0
            var reports = 0
            snapshot.attempts.zip(preview.results).forEach { (row,result) ->
                if (result.status == "matched_pending") {
                    check(row.state == "pending" && row.receiptId == null)
                    dao.update(row.copy(state="acknowledged",receiptId=checkNotNull(result.serverReceiptId)))
                    attempts++
                }
            }
            snapshot.reports.zip(preview.reportResults).forEach { (row,result) ->
                if (result.status == "matched_pending") {
                    check(row.receiptId == null)
                    dao.update(row.copy(receiptId=checkNotNull(result.serverReceiptId)))
                    reports++
                }
            }
            V2ReceiptDrainResult(preview,attempts,reports)
        }
    }
}
