package cloud.cyborgdev.paideuo

import java.io.IOException
import kotlinx.serialization.SerializationException
import retrofit2.HttpException

// Exact local development origins only. No hosted backend, even in debug builds.
internal fun isV2DeviceRehearsalAllowed(debug: Boolean, origin: String): Boolean =
    debug && origin in setOf("http://127.0.0.1:8090", "http://10.0.2.2:8090")

internal enum class V2RehearsalAction {
    INSPECT_LOCAL, DECLARE, PREPARE, SUBMIT_OR_REPLAY, INSPECT_SERVER
}

private val safeRehearsalServerMessages = setOf(
    "Invalid V2 device declaration.",
    "Invalid device queue observation.",
    "Invalid V2 receipt parity request (100 attempts / 1000 reports maximum).",
    "Invalid local journal entry.",
    "Invalid local queue report.",
    "Duplicate local attempt or operation identity.",
    "Duplicate local report identity.",
    "Program not found.",
    "V2 publication is required before declaring devices.",
    "No published V2 execution identity inventory.",
    "V1 schedule blocks V2 device declarations.",
    "V1 schedule blocks V2 device sync observations.",
    "Migration observation requires a reviewed, unchanged candidate.",
    "Device operation ID reused with different identity.",
    "Device key already declared with a different operation.",
    "Device operation ID reused with different evidence.",
    "Device observed an outdated publication inventory.",
    "Previous device report requires reconciliation.",
    "Previous device report fingerprint requires reconciliation.",
    "Stored device observation requires reconciliation.",
)

internal fun v2RehearsalFailure(action: V2RehearsalAction, error: Exception): String {
    val operation = when (action) {
        V2RehearsalAction.INSPECT_LOCAL -> "Inspect local journal"
        V2RehearsalAction.DECLARE -> "Declare this installation"
        V2RehearsalAction.PREPARE -> "Save queue observation"
        V2RehearsalAction.SUBMIT_OR_REPLAY -> "Send or replay saved observation"
        V2RehearsalAction.INSPECT_SERVER -> "Inspect server reconciliation"
    }
    val reason = when (error) {
        is HttpException -> {
            val detail = error.paideuoMessage()?.takeIf { it in safeRehearsalServerMessages }
            "HTTP ${error.code()}" + (detail?.let { ": $it" } ?: when (error.code()) {
                400 -> ": Request rejected."
                401, 403 -> ": Authentication or authorization failed."
                404 -> ": Route or program not found."
                409 -> ": Reconciliation conflict."
                else -> ": Server request failed."
            })
        }
        is SerializationException -> "Response or journal payload could not be decoded."
        is IOException -> "Network or local I/O failed."
        is IllegalArgumentException, is IllegalStateException ->
            "Protocol or local journal validation failed."
        else -> "Unexpected rehearsal failure."
    }
    return "$operation failed. $reason Inspect the local journal before retrying."
}
