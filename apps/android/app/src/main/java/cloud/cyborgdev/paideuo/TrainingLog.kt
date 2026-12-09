package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.CheckInPreferences
import cloud.cyborgdev.paideuo.contracts.models.MeasurementDefinition
import cloud.cyborgdev.paideuo.contracts.models.MeasurementWrite
import java.time.LocalDate
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.JsonObject
import retrofit2.HttpException

internal data class CheckInDay(
    val entry: JsonObject? = null,
    val preferences: CheckInPreferences,
) {
    val disabled get() = preferences.disabled.map { it.value }.toSet()
    val sleepInMinutes get() = preferences.durationUnit.value == "minutes"
}

internal class TrainingLog(
    private val api: PaideuoApi,
    private val session: () -> SavedSession?,
    private val onExpired: () -> Unit,
) {
    suspend fun checkIn(ownerId: String, date: LocalDate): CheckInDay = authorized(ownerId) { token ->
        coroutineScope {
            val entries = async { api.checkIns(token, date.toString(), date.toString()) }
            val preferences = async { api.checkInPreferences(token) }
            CheckInDay(entries.await().singleOrNull(), preferences.await())
        }
    }

    suspend fun checkInPreferences(ownerId: String) =
        authorized(ownerId, api::checkInPreferences)

    suspend fun saveCheckIn(ownerId: String, date: LocalDate, fields: JsonObject) =
        authorized(ownerId) { api.saveCheckIn(it, date.toString(), fields) }

    suspend fun definitions(ownerId: String) =
        authorized(ownerId, api::measurementDefinitions)

    suspend fun previous(ownerId: String, definition: MeasurementDefinition, date: LocalDate) =
        authorized(ownerId) {
            api.measurements(it, definition.key, definition.version, date.toString(), null, 1)
                .items.firstOrNull()
        }

    suspend fun history(ownerId: String, key: String, before: String?) =
        authorized(ownerId) { api.measurements(it, key, null, null, before, 20) }

    suspend fun record(ownerId: String, attempt: MeasurementWrite) =
        authorized(ownerId) { api.recordMeasurement(it, attempt) }

    suspend fun healthWindow(ownerId: String, sessionId: String) =
        authorized(ownerId) { api.healthConnectWindow(it, sessionId) }

    suspend fun importHealthRecording(ownerId: String, sessionId: String, payload: JsonObject) =
        authorized(ownerId) { api.importHealthConnectRecording(it, sessionId, payload) }

    private suspend fun <T> authorized(ownerId: String, request: suspend (String) -> T): T {
        val auth = checkNotNull(session()?.takeIf { it.ownerId == ownerId })
        try {
            return request(auth.token)
        } catch (error: HttpException) {
            if (error.code() == 401 && session() == auth) onExpired()
            throw error
        }
    }
}
