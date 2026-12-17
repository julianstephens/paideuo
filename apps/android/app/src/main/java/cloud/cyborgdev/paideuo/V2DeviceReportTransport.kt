package cloud.cyborgdev.paideuo

import java.util.UUID

/**
 * Explicit, opt-in report upload. This sends queue observations, NOT workout
 * results; it does not activate V2 or touch the V1 WorkoutSync/calendar path.
 *
 * The local report is committed before the POST, and only its exact matching
 * response can advance the persisted sequence. Any network, auth, decoding,
 * or server conflict leaves the original report untouched for replay.
 */
internal class V2DeviceReportTransport(
    private val api: PaideuoApi,
    private val journal: V2OfflineRepository,
    private val newOperationId: () -> String = { UUID.randomUUID().toString() },
) {
    suspend fun report(
        account: ExecutionAccount,
        programId: String,
        deviceKey: String,
        token: String,
    ): V2DeviceQueueReceipt {
        require(programId.isNotBlank() && deviceKey.isNotBlank())
        // Never infer authority from an HTTP success or an empty queue.
        val preflight = api.v2DeviceCutoverPreflight(token, programId)
        verifyV2DevicePreflight(preflight)
        require(preflight.programId == programId) {
            "The device report preflight belongs to another program."
        }
        val pending = journal.prepareObservation(
            account, programId, deviceKey, preflight.publicationHash,
            newOperationId(),
        )
        // The server either records this precise durable observation or
        // returns an error. Do not advance the sequence on a partial response.
        val receipt = api.submitV2DeviceQueueObservation(token, programId, pending)
        journal.acknowledgeObservation(account, programId, pending, receipt)
        return receipt
    }
}
