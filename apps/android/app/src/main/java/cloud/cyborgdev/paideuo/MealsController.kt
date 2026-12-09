package cloud.cyborgdev.paideuo

import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import retrofit2.HttpException

internal data class MealsState(
    val date: LocalDate = LocalDate.now(),
    val day: MealsDay? = null,
    val loading: Boolean = false,
    val error: String? = null,
)

internal data class MealSaveState(val busy: Boolean = false, val error: String? = null)

internal class MealsController(
    private val origin: String,
    private val repository: NutritionRepository,
    private val scope: CoroutineScope,
    private val session: () -> SavedSession?,
    private val onExpired: () -> Unit,
) {
    private val mutableDay = MutableStateFlow(MealsState())
    val day = mutableDay.asStateFlow()
    private val mutableSave = MutableStateFlow(MealSaveState())
    val save = mutableSave.asStateFlow()
    private val cache = linkedMapOf<LocalDate, MealsDay>()
    private var dayJob: Job? = null
    private var saveJob: Job? = null

    fun pending(ownerId: String) = repository.pending(ExecutionAccount(origin, ownerId))

    fun load(date: LocalDate) {
        val auth = session() ?: return
        dayJob?.cancel()
        mutableDay.value = MealsState(date, cache[date], loading = true)
        dayJob = scope.launch {
            try {
                val day = repository.day(auth.token, date)
                cache[date] = day
                if (cache.size > 8) cache.remove(cache.keys.first())
                mutableDay.value = MealsState(date, day)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (error.expired(auth)) onExpired()
                else mutableDay.value = MealsState(date, cache[date], error = "Could not load meals. Try again.")
            }
        }
    }

    suspend fun foods(query: String, after: String?) =
        authorized { auth -> repository.foods(auth.token, query, after) }

    suspend fun recent() = authorized { auth -> repository.recent(auth.token, account(auth)) }

    suspend fun entry(kind: MealKind, id: String) =
        authorized { auth -> repository.entry(auth.token, kind, id) }

    suspend fun rejectedDraft(id: String): MealDraft {
        val auth = checkNotNull(session())
        val write = checkNotNull(repository.pending(account(auth), id))
        check(write.rejected)
        return apiJson.decodeFromString(write.draft)
    }

    fun clearSaveError() {
        if (saveJob?.isActive != true) mutableSave.value = MealSaveState()
    }

    fun submit(draft: MealDraft, replaceId: String?, operationId: String, completed: (String) -> Unit) =
        write(completed) { account -> repository.enqueue(account, draft, replaceId, operationId = operationId) }

    suspend fun savedNotice(operationId: String): String? {
        val auth = session() ?: return null
        val write = repository.pending(account(auth), operationId) ?: return null
        return when {
            write.acknowledged -> "Meal saved."
            write.rejected -> "Review the saved change in Meals."
            else -> "Save pending. Retry from Meals."
        }
    }

    fun retry(id: String, completed: (String) -> Unit) =
        write(completed) { account ->
            checkNotNull(repository.pending(account, id)).also { check(!it.rejected) }
        }

    private fun write(
        completed: (String) -> Unit,
        pending: suspend (ExecutionAccount) -> PendingNutritionWrite,
    ) {
        val auth = session() ?: return
        if (saveJob?.isActive == true) return
        mutableSave.value = MealSaveState(busy = true)
        saveJob = scope.launch {
            try {
                val write = pending(account(auth))
                if (write.rejected) {
                    mutableSave.value = MealSaveState()
                    completed("Review the saved change in Meals.")
                    return@launch
                }
                val message = try {
                    repository.send(auth.token, write)
                    val draft = apiJson.decodeFromString<MealDraft>(write.draft)
                    val affected = listOfNotNull(draft.date, draft.originalDate).map(LocalDate::parse)
                    affected.forEach(cache::remove)
                    if (mutableDay.value.date in affected) load(mutableDay.value.date)
                    if (draft.kind == MealKind.Planned) "Saved to the daily plan." else "Saved to the meal log."
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    val rejected = error is HttpException && error.code() in setOf(400, 404, 409, 422)
                    val detail = when {
                        rejected -> (error as HttpException).nutritionMessage()
                            ?: "Paideuo could not apply this change."
                        error is HttpException && error.code() == 429 -> "Too many requests. Wait a minute and retry."
                        error is HttpException && error.code() == 403 -> "This account could not save the entry."
                        else -> "Saved on this device. Retry when you can reach Paideuo."
                    }
                    repository.failure(write, detail, rejected)
                    if (error.expired(auth)) {
                        onExpired()
                        return@launch
                    }
                    if (rejected) "Review the saved change in Meals." else "Save pending. Retry from Meals."
                }
                mutableSave.value = MealSaveState()
                completed(message)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                mutableSave.value = MealSaveState(
                    error = (error as? IllegalStateException)?.message ?: "Could not save this entry. Try again.",
                )
            }
        }
    }

    fun reset() {
        dayJob?.cancel()
        saveJob?.cancel()
        cache.clear()
        mutableDay.value = MealsState()
        mutableSave.value = MealSaveState()
    }

    private fun account(auth: SavedSession) = ExecutionAccount(origin, checkNotNull(auth.ownerId))

    private fun Exception.expired(auth: SavedSession) =
        this is HttpException && code() == 401 && session() == auth

    private suspend fun <T> authorized(block: suspend (SavedSession) -> T): T {
        val auth = checkNotNull(session())
        try {
            return block(auth)
        } catch (error: HttpException) {
            if (error.expired(auth)) onExpired()
            throw error
        }
    }
}

private fun HttpException.nutritionMessage(): String? = runCatching {
    response()?.errorBody()?.string()?.let { (apiJson.parseToJsonElement(it) as? JsonObject)?.string("message") }
}.getOrNull()
