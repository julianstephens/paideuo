package cloud.cyborgdev.paideuo

import java.io.IOException
import java.time.LocalDate
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import retrofit2.HttpException

internal fun HttpException.isExpiredSession() = code() == 401 || code() == 403

internal class WorkoutSync(private val api: PaideuoApi, private val executions: ExecutionRepository) {
    suspend fun submit(account: ExecutionAccount, id: String, token: String): LocalDate? {
        val execution = checkNotNull(executions.read(account, id))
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

    private suspend fun remoteSession(execution: WorkoutExecution, token: String) =
        api.schedule(token, execution.scheduledDate, execution.scheduledDate)
            .firstOrNull { it.string("id") == execution.sessionId }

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
            response["completion"] is JsonObject && response["componentResults"] is JsonArray
        ) { "Paideuo did not confirm the completion. Retry sync." }
        return executions.markSynced(account, execution.id, payload, revision)
    }

    private fun components(prescription: JsonObject) =
        (prescription["components"] as? JsonArray).orEmpty()
}
