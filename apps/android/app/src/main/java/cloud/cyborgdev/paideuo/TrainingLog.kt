package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.CheckInPreferences
import cloud.cyborgdev.paideuo.contracts.models.GoogleHealthRecoveryDay
import java.time.LocalDate
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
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
    private val journal: LogWriteJournal? = null,
    private val onExpired: () -> Unit,
) {
    private val preferencesCache = DisplayReadCache<SavedSession, CheckInPreferences>(capacity = 1)
    private val catalogCache = DisplayReadCache<SavedSession, List<PerformanceDefinition>>(capacity = 1)
    private val preferencesLock = Mutex()
    private val catalogLock = Mutex()

    fun clearDisplayReads() {
        preferencesCache.clear()
        catalogCache.clear()
    }

    private suspend fun <T : Any> displayRead(
        ownerId: String,
        force: Boolean,
        cache: DisplayReadCache<SavedSession, T>,
        mutex: Mutex,
        read: suspend (String) -> T,
    ): T = authorized(ownerId) { token ->
        val auth = SavedSession(token, ownerId)
        mutex.withLock {
            check(session() == auth)
            if (!force) cache.fresh(auth)?.let { return@withLock it }
            val result = read(token)
            check(session() == auth)
            cache.put(auth, result)
            result
        }
    }

    suspend fun checkIn(ownerId: String, date: LocalDate, force: Boolean = false): CheckInDay = authorized(ownerId) { token ->
        coroutineScope {
            val entries = async { api.checkIns(token, date.toString(), date.toString()) }
            val preferences = async { checkInPreferences(ownerId, force) }
            CheckInDay(entries.await().singleOrNull(), preferences.await())
        }
    }

    suspend fun checkInPreferences(ownerId: String, force: Boolean = false) =
        displayRead(ownerId, force, preferencesCache, preferencesLock, api::checkInPreferences)

    suspend fun checkInGoogleHealth(ownerId: String, date: LocalDate) = authorized(ownerId) { token ->
        val civilDate = date.toString()
        val response = api.checkInGoogleHealth(token, civilDate, civilDate)
        (response["days"] as? JsonObject)?.get(civilDate)
            ?.let { apiJson.decodeFromJsonElement<GoogleHealthRecoveryDay>(it) }
    }


    suspend fun pendingCheckIn(ownerId: String, date: LocalDate) =
        journal?.read(ownerId, "checkin", date.toString())

    suspend fun pendingPerformance(ownerId: String) = journal?.measurements(ownerId).orEmpty()

    suspend fun discardPending(write: PendingLogWrite) {
        journal?.discard(write)
    }

    suspend fun saveCheckIn(ownerId: String, date: LocalDate, fields: JsonObject): JsonObject {
        val stored = journal?.stage(ownerId, "checkin", date.toString(), fields.toString())
        return try {
            val result = authorized(ownerId) { api.saveCheckIn(it, date.toString(), fields) }
            // The server may omit/ignore fields disabled by settings; callers inspect the response.
            if (stored != null) journal?.acknowledged(stored)
            result
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            if (stored != null) journal?.failure(stored, classifyWriteFailure(failure), failure.message?.take(300))
            throw failure
        }
    }

    suspend fun definitions(ownerId: String, force: Boolean = false): List<PerformanceDefinition> =
        displayRead(ownerId, force, catalogCache, catalogLock) { token ->
            val response = api.performanceDefinitions(token)
            require(response.schemaVersion == 1) { "Unsupported measurement schema version." }
            response.definitions.filter { it.status == "published" }
                .groupBy { it.source to it.slug }
                .values.mapNotNull { versions -> versions.maxByOrNull { it.version } }
        }

    suspend fun previous(ownerId: String, definition: PerformanceDefinition, date: LocalDate): PerformanceRecord? =
        authorized(ownerId) {
            api.performanceRecords(it, definition.id, date.toString(), null, 1).records.firstOrNull()
        }

    suspend fun history(ownerId: String, definition: PerformanceDefinition, cursor: String?) =
        authorized(ownerId) { api.performanceRecords(it, definition.id, null, cursor, 20) }

    suspend fun record(
        ownerId: String, write: PerformanceWrite, definition: PerformanceDefinition? = null,
    ): PerformanceRecord {
        val existing = journal?.read(ownerId, "performance", write.operationId)
        val original = existing?.let { apiJson.decodeFromString<PendingPerformance>(it.payload).write }
        require(original == null || original == write) {
            "An unsynced measurement already exists. Retry the original values before editing."
        }
        val payload = existing?.payload
            ?: definition?.let { apiJson.encodeToString(PendingPerformance(it, write)) }
            ?: apiJson.encodeToString(write)
        val stored = journal?.stage(ownerId, "performance", write.operationId, payload)
        return try {
            val result = authorized(ownerId) { api.savePerformanceRecord(it, write) }
            if (stored != null) journal?.acknowledged(stored)
            result
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            if (stored != null) journal?.failure(stored, classifyWriteFailure(failure), failure.message?.take(300))
            throw failure
        }
    }

    suspend fun exerciseIsLoaded(ownerId: String, id: String): Boolean =
        authorized(ownerId) { token ->
            (api.exerciseDefinition(token, id)["isLoaded"] as? kotlinx.serialization.json.JsonPrimitive)?.content == "true"
        }

    suspend fun exerciseLoadHistory(ownerId: String, id: String): List<LastStrengthLoad> =
        authorized(ownerId) { token ->
            LastStrengthLoad.fromHistory(api.exerciseLoadHistory(token, id))
        }

    suspend fun latestStrengthLoad(ownerId: String, exercise: String, exerciseId: String?, date: String, sessionId: String): LastStrengthLoad? =
        authorized(ownerId) { token ->
            LastStrengthLoad.from(api.latestStrengthLoad(token, exercise, exerciseId, date, sessionId))
        }

    suspend fun heartRateRecording(ownerId: String, sessionId: String) =
        authorized(ownerId) { api.heartRateRecording(it, sessionId) }

    suspend fun componentRanges(ownerId: String, sessionId: String) =
        authorized(ownerId) { api.componentRanges(it, sessionId) }

    suspend fun saveComponentRanges(ownerId: String, sessionId: String, body: JsonObject) =
        authorized(ownerId) { api.saveComponentRanges(it, sessionId, body) }

    suspend fun heartRateStatus(ownerId: String, sessionId: String) =
        authorized(ownerId) { api.heartRateCheck(it, sessionId) }

    suspend fun retryHeartRate(ownerId: String, sessionId: String) =
        authorized(ownerId) { api.syncHeartRate(it, sessionId) }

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
