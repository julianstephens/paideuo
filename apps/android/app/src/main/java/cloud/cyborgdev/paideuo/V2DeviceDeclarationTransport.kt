package cloud.cyborgdev.paideuo

/**
 * Explicit device self-declaration. Does not register a trusted device, grant
 * execution rights or send any offline workout evidence.
 *
 * The same installation key and operation ID are reused for each program
 * across retries. A different operation cannot silently rename a declaration.
 */
internal class V2DeviceDeclarationTransport(
    private val api: PaideuoApi,
    private val identity: V2InstallationIdentity,
) {
    suspend fun declare(
        programId: String,
        token: String,
        label: String = "Android",
    ): V2DeviceDeclarationReceipt {
        require(programId.isNotBlank() && label.length <= 120)
        val key = identity.deviceKey()
        val request = V2DeviceDeclaration(
            deviceKey = key,
            operationId = "declare:$key",
            label = label,
        )
        val receipt = api.declareV2Device(token, programId, request)
        verifyV2DeclarationReceipt(programId, request, receipt)
        return receipt
    }

    suspend fun inventory(programId: String, token: String): V2ProvisionalDeviceInventory {
        require(programId.isNotBlank())
        return api.v2DeclaredDevices(token, programId).also {
            verifyV2ProvisionalInventory(programId, it)
        }
    }
}
