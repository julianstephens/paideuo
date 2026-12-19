package cloud.cyborgdev.paideuo

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable

/** Copyable credential possession is NOT hardware attestation or full enrollment. */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class V2CredentialEnrollment(
    @EncodeDefault val schemaVersion: Int = 2,
    @EncodeDefault val kind: String = "v2_installation_credential_enrollment",
    val deviceKey: String,
    val operationId: String,
    val credentialHash: String,
)

@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class V2CredentialProof(
    @EncodeDefault val schemaVersion: Int = 2,
    @EncodeDefault val kind: String = "v2_installation_credential_proof",
    val deviceKey: String,
    val credential: String,
)

@Serializable
data class V2CredentialObservation(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val deviceKey: String,
    val credentialObserved: Boolean,
    val replayed: Boolean,
    val installationVerified: Boolean,
    val enrolledDeviceSetVerified: Boolean,
    val canExecute: Boolean,
    val executionEnabled: Boolean,
    val completionEnabled: Boolean,
    val offlineSyncAuthority: String,
)

internal fun validateV2CredentialObservation(
    programId: String,
    deviceKey: String,
    result: V2CredentialObservation,
    expectedObserved: Boolean,
) {
    require(result.schemaVersion == 2 &&
        result.kind == "v2_installation_credential_observation")
    require(result.programId == programId && result.deviceKey == deviceKey)
    require(result.credentialObserved == expectedObserved)
    require(!result.installationVerified && !result.enrolledDeviceSetVerified)
    require(!result.canExecute && !result.executionEnabled && !result.completionEnabled)
    require(result.offlineSyncAuthority == "unverified")
}
