package cloud.cyborgdev.paideuo

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

internal enum class HeartRateSyncKind {
    READY, STALE, WAITING, NOT_CONNECTED, PERMISSION_DENIED,
    PROVIDER_UNAVAILABLE, NOT_ELIGIBLE, REQUEST_FAILED, INCOMPLETE, TOO_LARGE, UNKNOWN,
}

/** Interpret the backend's authoritative check response; do not guess from a missing recording. */
internal data class HeartRateSyncStatus(
    val kind: HeartRateSyncKind,
    val headline: String,
    val explanation: String,
    val canRetryCloud: Boolean,
    val nextSyncAt: Long?,
    val attemptedAt: Long?,
    val provider: String?,
    val sampleCount: Long?,
    val sources: List<String>,
    val stale: Boolean,
    val outcome: String?,
) {
    companion object {
        fun from(response: JsonObject): HeartRateSyncStatus {
            fun JsonObject.flag(key: String) = this[key]?.jsonPrimitive?.booleanOrNull == true
            fun JsonObject.number(key: String) = this[key]?.jsonPrimitive?.longOrNull
            val available = response.flag("available")
            val connected = response.flag("connected")
            val eligible = response.flag("eligible")
            val summary = (response["summary"] as? JsonObject) ?: JsonObject(emptyMap())
            val recording = (response["recording"] as? JsonObject) ?: JsonObject(emptyMap())
            val outcome = summary["outcome"]?.jsonPrimitive?.content
            val provider = recording["provider"]?.jsonPrimitive?.content
            val hasRecording = recording.isNotEmpty()
            val stale = recording.flag("stale")
            val kind = when {
                hasRecording && !stale -> HeartRateSyncKind.READY
                !eligible -> HeartRateSyncKind.NOT_ELIGIBLE
                !available -> HeartRateSyncKind.PROVIDER_UNAVAILABLE
                !connected || outcome == "reconnect_required" -> HeartRateSyncKind.NOT_CONNECTED
                outcome == "permission_denied" -> HeartRateSyncKind.PERMISSION_DENIED
                hasRecording -> HeartRateSyncKind.STALE
                outcome == "empty" -> HeartRateSyncKind.WAITING
                outcome == "request_failed" -> HeartRateSyncKind.REQUEST_FAILED
                outcome == "incomplete" -> HeartRateSyncKind.INCOMPLETE
                outcome == "recording_too_large" -> HeartRateSyncKind.TOO_LARGE
                else -> HeartRateSyncKind.UNKNOWN
            }
            val (headline, explanation) = when (kind) {
                HeartRateSyncKind.READY -> "Recording available" to "A heart-rate recording is saved for this workout."
                HeartRateSyncKind.STALE -> "Earlier recording available" to "The saved recording belongs to a different workout time window. It has not been replaced."
                HeartRateSyncKind.WAITING -> "Heart rate not available yet" to "Google Health returned no samples in the workout window. This does not prove that the recording is missing."
                HeartRateSyncKind.NOT_CONNECTED -> "Google Health not connected" to "Connect or reconnect Google Health in the web app's Settings. Existing Health Connect imports remain separate."
                HeartRateSyncKind.PERMISSION_DENIED -> "Heart-rate permission denied" to "Google Health refused heart-rate access. Review the provider permissions in the web app's Settings."
                HeartRateSyncKind.PROVIDER_UNAVAILABLE -> "Cloud sync unavailable" to "Google Health syncing is not configured on the server. You can still try an on-device Health Connect import."
                HeartRateSyncKind.NOT_ELIGIBLE -> "Workout timing unavailable" to "Complete and synchronize a workout with valid timing before requesting heart-rate data."
                HeartRateSyncKind.REQUEST_FAILED -> "Sync request failed" to "The provider request failed. The existing recording, if any, was preserved."
                HeartRateSyncKind.INCOMPLETE -> "Sync incomplete" to "Not all provider pages were retrieved. Retry to avoid treating partial data as complete."
                HeartRateSyncKind.TOO_LARGE -> "Recording too large" to "The provider recording exceeds the supported storage limit."
                HeartRateSyncKind.UNKNOWN -> "No recording saved" to "No cloud synchronization result is available yet. This is not evidence that the provider has no data."
            }
            val sources = (recording["sources"] as? kotlinx.serialization.json.JsonArray)
                ?.mapNotNull { runCatching { it.jsonPrimitive.content }.getOrNull() }.orEmpty()
            return HeartRateSyncStatus(
                kind, headline, explanation,
                available && connected && eligible && kind !in setOf(
                    HeartRateSyncKind.READY,
                    HeartRateSyncKind.TOO_LARGE,
                    HeartRateSyncKind.NOT_CONNECTED,
                    HeartRateSyncKind.PERMISSION_DENIED,
                ),
                response.number("nextSyncAt"),
                summary.number("attemptedAt"),
                provider,
                recording.number("sampleCount"),
                sources, stale, outcome,
            )
        }
    }
}
