package cloud.cyborgdev.paideuo

import java.io.IOException
import java.time.LocalDate
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import retrofit2.HttpException

/**
 * A successful HTTP response alone cannot confirm individual sets. Compare stable set numbers
 * and notes to the server-returned component results before clearing the pending local payload.
 * The server may normalize absent notes to the empty string.
 */
internal fun strengthResultsConfirmed(request: JsonObject, response: JsonObject): Boolean {
    val submitted = (request["componentResults"] as? JsonArray).orEmpty()
    val returned = (response["componentResults"] as? JsonArray).orEmpty()
        .mapNotNull { it as? JsonObject }.associateBy { it.string("componentKey") }
    return submitted.all { raw ->
        val component = raw as? JsonObject ?: return@all false
        val records = component["strengthSets"] as? JsonArray ?: return@all true
        val current = returned[component.string("componentKey")] ?: return@all false
        val saved = (current["strengthSets"] as? JsonArray).orEmpty()
            .mapNotNull { it as? JsonObject }.associateBy { it.string("setNumber") }
        records.all { record ->
            val set = record as? JsonObject ?: return@all false
            val confirmed = saved[set.string("setNumber")] ?: return@all false
            (set.string("notes") ?: "") == (confirmed.string("notes") ?: "")
        } && saved.size == records.size
    }
}

internal fun unavailableResultsConfirmed(request: JsonObject, response: JsonObject): Boolean {
    val submitted = (request["completion"] as? JsonObject)?.get("unavailableMeasurements") as? JsonArray ?: return true
    val returned = ((response["completion"] as? JsonObject)?.get("unavailableMeasurements") as? JsonArray).orEmpty()
    return submitted.size == returned.size && submitted.toSet() == returned.toSet()
}

// An older server may accept a completion but discard an unknown field. Do
// not clear the durable sync payload until the declared evidence is echoed.
internal fun componentOutcomesConfirmed(request: JsonObject, response: JsonObject): Boolean {
    val submitted = request["componentExecutions"] as? JsonArray ?: return true
    val returned = (response["componentExecutions"] as? JsonArray).orEmpty()
    return submitted.size == returned.size && submitted.toSet() == returned.toSet()
}

internal fun HttpException.isExpiredSession() = code() == 401 || code() == 403

internal class WorkoutSync(private val api: PaideuoApi, private val executions: ExecutionRepository) {
    suspend fun submit(account: ExecutionAccount, id: String, token: String): LocalDate? {
        val execution = checkNotNull(executions.read(account, id))
        check(!execution.isV2Runtime) { "This workout cannot use the selected synchronization path." }
        if ((execution.state != ExecutionState.finished && !execution.needsStrengthSetSync) ||
            execution.progress.conflictRevision != null
        ) return null
        try {
            val timezone = if (execution.progress.timezone == null && execution.progress.syncPayload == null) {
                remoteSession(execution, token)?.string("timezone")
            } else null
            val payload = executions.prepareSync(account, id, timezone)
            if (send(account, execution, token, payload)) {
                send(account, execution, token, executions.prepareSync(account, id))
            }
            return LocalDate.parse(execution.scheduledDate)
        } catch (_: IOException) {
            error("Could not reach Paideuo. Your workout is saved. Try syncing again.")
        } catch (_: SerializationException) {
            error("Could not read the sync response. Your workout is saved. Try syncing again.")
        } catch (failure: HttpException) {
            if (failure.isExpiredSession()) throw failure
            error("Could not refresh the Paideuo session. Your workout is saved. Try syncing again.")
        }
    }

    private suspend fun remoteSession(execution: WorkoutExecution, token: String): JsonObject? =
        try {
            api.scheduleSession(token, execution.sessionId, execution.scheduledDate)
                .takeIf { it.string("id") == execution.sessionId && it.string("scheduledDate") == execution.scheduledDate }
        } catch (failure: HttpException) {
            if (failure.code() == 404) null else throw failure
        }

    private suspend fun send(
        account: ExecutionAccount, execution: WorkoutExecution, token: String, payload: JsonObject,
    ): Boolean {
        val response = try {
            api.submitExecution(token, execution.sessionId, payload)
        } catch (failure: HttpException) {
            when (failure.code()) {
                401, 403 -> throw failure
                409 -> {
                    val remote = remoteSession(execution, token)
                    val revision = remote?.string("revision")
                        ?: error("The session is no longer on its original date. Your workout is saved on this device.")
                    val prescription = remote["prescription"] as? JsonObject
                    val local = apiJson.parseToJsonElement(execution.prescriptionJson) as JsonObject
                    val localTimezone = executions.read(account, execution.id)?.progress?.timezone
                    val status = remote.string("status")
                    check(prescription != null && components(prescription) == components(local) &&
                        (prescription["requiredMeasurements"] as? JsonArray).orEmpty() == (local["requiredMeasurements"] as? JsonArray).orEmpty() &&
                        (localTimezone == null || localTimezone == remote.string("timezone")) &&
                        status in listOf("planned", "skipped", "completed")
                    ) { "The workout prescription changed on Paideuo. Your recording is saved on this device." }
                    executions.flagSyncConflict(account, execution.id, revision, status == "completed")
                    error("The session changed on Paideuo. Review the conflict before syncing.")
                }
                400 -> {
                    executions.rejectSync(account, execution.id)
                    val body = failure.response()?.errorBody()?.string()
                    val message = body?.let {
                        (runCatching { apiJson.parseToJsonElement(it) }.getOrNull() as? JsonObject)?.string("message")
                    }
                    error(message?.takeIf(String::isNotBlank)
                        ?: "Paideuo rejected this completion. Check the recorded results.")
                }
                404 -> error("The session is no longer available. Your workout is saved on this device.")
                else -> error("Could not sync the workout. Your workout is saved. Try syncing again.")
            }
        }
        val revision = response.string("revision")
        check(!revision.isNullOrBlank() && response.string("status") == "completed" &&
            response["completion"] is JsonObject && response["componentResults"] is JsonArray &&
            strengthResultsConfirmed(payload, response) && unavailableResultsConfirmed(payload, response) &&
            componentOutcomesConfirmed(payload, response)
        ) { "Paideuo did not confirm the submitted component outcomes, measurements or set details. Your local result is preserved." }
        return executions.markSynced(account, execution.id, payload, revision, (response["completion"] as? JsonObject)?.get("unavailableMeasurements") as? JsonArray ?: JsonArray(emptyList()))
    }

    private fun components(prescription: JsonObject) =
        (prescription["components"] as? JsonArray).orEmpty()
}

