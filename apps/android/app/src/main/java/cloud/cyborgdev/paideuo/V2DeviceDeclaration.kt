package cloud.cyborgdev.paideuo

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable

// Self-declaration is not verification of possession or complete device enrollment.
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class V2DeviceDeclaration(
    @EncodeDefault val schemaVersion: Int = 2,
    @EncodeDefault val kind: String = "v2_device_declaration",
    val deviceKey: String,
    val operationId: String,
    val label: String,
)

@Serializable
data class V2DeviceDeclarationReceipt(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val deviceKey: String,
    val operationId: String,
    val declarationId: String,
    val replayed: Boolean,
    val verified: Boolean,
    val canExecute: Boolean,
    val enrolledDeviceSetVerified: Boolean,
    val offlineSyncAuthority: String,
)

@Serializable
data class V2ProvisionalDeviceInventory(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val declaredDeviceCount: Int,
    val unreportedDeclaredDeviceCount: Int,
    val unknownReportKeys: List<String>,
    val devices: List<V2DeclaredDevice>,
    val ready: Boolean,
    val enrolledDeviceSetVerified: Boolean,
    val executionEnabled: Boolean,
    val completionEnabled: Boolean,
    val offlineSyncAuthority: String,
)

@Serializable
data class V2DeclaredDevice(
    val deviceKey: String,
    val label: String,
    val declarationId: String,
    val reported: Boolean,
    val lastReportedSequence: Int?,
    val verified: Boolean,
    val canExecute: Boolean,
)

internal fun verifyV2DeclarationReceipt(
    programId: String,
    submitted: V2DeviceDeclaration,
    receipt: V2DeviceDeclarationReceipt,
) {
    require(receipt.schemaVersion == 2 && receipt.kind == "v2_device_declaration_receipt")
    require(receipt.programId == programId &&
        receipt.deviceKey == submitted.deviceKey &&
        receipt.operationId == submitted.operationId &&
        receipt.declarationId.isNotBlank())
    require(!receipt.verified && !receipt.canExecute && !receipt.enrolledDeviceSetVerified)
    require(receipt.offlineSyncAuthority == "unverified")
}

internal fun verifyV2ProvisionalInventory(
    programId: String,
    inventory: V2ProvisionalDeviceInventory,
) {
    require(inventory.schemaVersion == 2 && inventory.kind == "v2_provisional_device_inventory")
    require(inventory.programId == programId)
    require(!inventory.ready && !inventory.enrolledDeviceSetVerified)
    require(!inventory.executionEnabled && !inventory.completionEnabled)
    require(inventory.offlineSyncAuthority == "unverified")
    require(inventory.declaredDeviceCount == inventory.devices.size)
    require(inventory.unreportedDeclaredDeviceCount == inventory.devices.count { !it.reported })
    require(inventory.devices.none { it.verified || it.canExecute })
    require(inventory.devices.map { it.deviceKey }.distinct().size == inventory.devices.size)
}
