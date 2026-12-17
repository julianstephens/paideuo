package cloud.cyborgdev.paideuo

/**
 * Read-only triage of server observations against the current installation's
 * Room evidence. This never submits, discards, or reconciles a V2 attempt.
 */
internal class V2ReconciliationReader(
    private val api: PaideuoApi,
    private val journal: V2OfflineRepository,
    private val identity: V2InstallationIdentity,
) {
    suspend fun inspect(
        account: ExecutionAccount,
        programId: String,
        token: String,
    ): V2ReconciliationReview {
        require(programId.isNotBlank())
        val deviceKey = identity.deviceKey()
        val diagnostics = api.v2DeviceReconciliation(token, programId)
        verifyV2DeviceReconciliation(programId, diagnostics)
        val inventory = api.v2DeclaredDevices(token, programId)
        verifyV2ProvisionalInventory(programId, inventory)
        val pending = journal.pending(account, programId)
        return reviewV2Reconciliation(diagnostics, inventory, pending, deviceKey)
    }
}
