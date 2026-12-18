package cloud.cyborgdev.paideuo

import java.security.MessageDigest
import kotlinx.serialization.Serializable
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi

// An observation describes only THIS installation's known local queue.
// It cannot prove no other device has pending attempts or activate V2.
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class V2DeviceQueueObservation(
    @EncodeDefault val schemaVersion: Int = 2,
    @EncodeDefault val kind: String = "v2_device_queue_observation",
    val deviceKey: String,
    val operationId: String,
    val sequence: Int,
    val publicationHash: String,
    val pendingAttemptIds: List<String>,
    val pendingCount: Int,
    val queueHash: String,
)

@Serializable
data class V2DeviceQueueReceipt(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val deviceKey: String,
    val sequence: Int,
    val operationId: String,
    val publicationHash: String,
    val queueHash: String,
    val pendingCount: Int,
    val receiptId: String,
    val replayed: Boolean,
    val ready: Boolean,
    val offlineSyncAuthority: String,
)

@Serializable
data class V2DeviceCutoverPreflight(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val publicationHash: String,
    val reportedDeviceCount: Int,
    val devices: List<V2DeviceReportSummary>,
    val ready: Boolean,
    val executionEnabled: Boolean,
    val completionEnabled: Boolean,
    val offlineSyncAuthority: String,
    val enrolledDeviceSetVerified: Boolean,
)

@Serializable
data class V2DeviceReportSummary(
    val deviceKey: String,
    val sequence: Int,
    val pendingAttemptIds: List<String>,
    val pendingCount: Int,
    val queueHash: String,
    val publicationHash: String,
    val recordId: String,
    val stale: Boolean,
)

internal fun v2QueueHash(attemptIds: List<String>): String {
    val encoded = apiJson.encodeToString(attemptIds).toByteArray(Charsets.UTF_8)
    return MessageDigest.getInstance("SHA-256").digest(encoded)
        .joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
}

internal fun verifyV2DeviceReport(report: V2DeviceQueueObservation) {
    require(report.schemaVersion == 2 && report.kind == "v2_device_queue_observation")
    require(report.deviceKey.matches(Regex("^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")))
    require(report.operationId.matches(Regex("^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")))
    require(report.sequence >= 1 && report.pendingCount == report.pendingAttemptIds.size)
    require(report.pendingAttemptIds.size <= 10000)
    require(report.pendingAttemptIds.all {
        it.matches(Regex("^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$"))
    })
    require(report.pendingAttemptIds == report.pendingAttemptIds.distinct().sorted())
    require(report.publicationHash.matches(Regex("^[a-f0-9]{64}$")))
    require(v2QueueHash(report.pendingAttemptIds) == report.queueHash)
}

internal fun verifyV2DeviceReceipt(
    sent: V2DeviceQueueObservation,
    receipt: V2DeviceQueueReceipt,
) {
    verifyV2DeviceReport(sent)
    require(receipt.schemaVersion == 2 && receipt.kind == "v2_device_queue_receipt")
    require(receipt.deviceKey == sent.deviceKey && receipt.sequence == sent.sequence)
    require(receipt.operationId == sent.operationId)
    require(receipt.publicationHash == sent.publicationHash)
    require(receipt.queueHash == sent.queueHash && receipt.pendingCount == sent.pendingCount)
    require(receipt.receiptId.isNotBlank() && !receipt.ready)
    require(receipt.offlineSyncAuthority == "unverified")
}

internal fun verifyV2DevicePreflight(response: V2DeviceCutoverPreflight) {
    require(response.schemaVersion == 2 && response.kind == "v2_device_cutover_preflight")
    require(!response.ready && !response.executionEnabled && !response.completionEnabled)
    require(!response.enrolledDeviceSetVerified)
    require(response.offlineSyncAuthority == "unverified")
}

