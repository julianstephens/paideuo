package cloud.cyborgdev.paideuo

import androidx.room.withTransaction
import cloud.cyborgdev.paideuo.contracts.models.NutritionConsumedGetResponse
import cloud.cyborgdev.paideuo.contracts.models.NutritionConsumedGetResponseDataSnapshot
import cloud.cyborgdev.paideuo.contracts.models.NutritionConsumedGetResponseDataSnapshotMacros
import cloud.cyborgdev.paideuo.contracts.models.NutritionDaysSummaryRangeRequest
import cloud.cyborgdev.paideuo.contracts.models.NutritionDaysSummaryRangeResponse
import cloud.cyborgdev.paideuo.contracts.models.NutritionFoodsGetResponse
import cloud.cyborgdev.paideuo.contracts.models.NutritionFoodsListRequest
import cloud.cyborgdev.paideuo.contracts.models.NutritionFoodsListResponse
import cloud.cyborgdev.paideuo.contracts.models.NutritionFoodsListResponseItemsInnerData
import cloud.cyborgdev.paideuo.contracts.models.NutritionPlannedGetResponse
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.util.UUID
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import retrofit2.HttpException

internal data class MealFoodPage(val foods: List<MealFood>, val next: String?)

internal class NutritionRepository(private val api: PaideuoApi, private val database: ScheduleDatabase) {
    private val dao = database.nutrition()

    suspend fun day(token: String, date: LocalDate): MealsDay = coroutineScope {
        val civilDate = date.toString()
        val summary = async {
            val request = NutritionDaysSummaryRangeRequest(civilDate, civilDate, autoTargets = true)
            val response = api.nutrition(token, "days", "summary_range", apiJson.encodeToJsonElement(request).jsonObject)
            apiJson.decodeFromJsonElement<NutritionDaysSummaryRangeResponse>(response).days.single { it.date == civilDate }
        }
        val planned = async { entries(token, MealKind.Planned, civilDate) }
        val logged = async { entries(token, MealKind.Logged, civilDate) }
        val daily = summary.await()
        val targets = daily.target.macros?.let {
            listOf(it.calories, it.protein, it.carbohydrate, it.fat)
                .zip(NutritionMacro.entries).mapNotNull { (target, macro) ->
                    target?.value?.let { amount -> macro to amount }
                }.toMap()
        }.orEmpty()
        val totals = with(daily.consumed.macros) {
            listOf(calories, protein, carbohydrate, fat).zip(NutritionMacro.entries)
                .mapNotNull { (total, macro) -> total?.let { macro to MealMacroTotal(it.subtotal, it.knownCount) } }
                .toMap()
        }
        MealsDay(date, logged.await(), planned.await(), targets, totals, daily.consumed.entryCount,
            daily.target.active && daily.targetProgramId != null)
    }

    private suspend fun entries(token: String, kind: MealKind, date: String): List<MealEntry> {
        val entries = mutableListOf<MealEntry>()
        var cursor: String? = null
        do {
            val response = api.nutrition(token, kind.path, "list", buildJsonObject {
                put("date", date)
                put("limit", 100)
                cursor?.let { put("after", it) }
            })
            val items = response.getValue("items") as JsonArray
            entries += items.map { it.jsonObject.asMealEntry(kind) }
            val next = response.string("next")
            check(next == null || next != cursor) { "Paideuo returned a repeated page." }
            cursor = next
        } while (cursor != null)
        return entries
    }

    suspend fun entry(token: String, kind: MealKind, id: String): MealEntry =
        api.nutrition(token, kind.path, "get", buildJsonObject { put("id", id) }).asMealEntry(kind)

    suspend fun foods(token: String, query: String, after: String?): MealFoodPage {
        val request = NutritionFoodsListRequest(after = after, limit = 30, search = query.trim().take(200))
        val response = api.nutrition(token, "foods", "list", apiJson.encodeToJsonElement(request).jsonObject)
        val page = apiJson.decodeFromJsonElement<NutritionFoodsListResponse>(response)
        return MealFoodPage(page.items.map { it.data.asMealFood(it.id) }, page.next)
    }

    suspend fun recent(token: String, account: ExecutionAccount): List<MealFood> = coroutineScope {
        dao.recentFoods(account.origin, account.ownerId).map { id ->
            async {
                try {
                    val response = api.nutrition(token, "foods", "get", buildJsonObject { put("id", id) })
                    val item = apiJson.decodeFromJsonElement<NutritionFoodsGetResponse>(response)
                    item.data.takeUnless { it.archived == true }?.asMealFood(id)
                } catch (error: HttpException) {
                    if (error.code() == 404) null else throw error
                }
            }
        }.awaitAll().filterNotNull()
    }

    fun pending(account: ExecutionAccount) = dao.pending(account.origin, account.ownerId)

    suspend fun pending(account: ExecutionAccount, id: String) = dao.read(account.origin, account.ownerId, id)

    suspend fun enqueue(
        account: ExecutionAccount,
        draft: MealDraft,
        replaceId: String? = null,
        now: OffsetDateTime = OffsetDateTime.now(),
        zone: ZoneId = ZoneId.systemDefault(),
        operationId: String = UUID.randomUUID().toString(),
    ): PendingNutritionWrite = database.withTransaction {
        pending(account, operationId)?.let { return@withTransaction it }
        if (replaceId != null) {
            val replaced = checkNotNull(pending(account, replaceId))
            check(replaced.rejected) { "Retry the saved request before making changes." }
            dao.delete(account.origin, account.ownerId, replaceId)
        }
        draft.entryId?.let { id ->
            check(dao.pendingEdits(account.origin, account.ownerId, draft.kind.path, id) == 0) {
                "This meal already has a saved change. Retry it from Meals."
            }
        }
        val write = PendingNutritionWrite(
            account.origin, account.ownerId, operationId, draft.kind.path,
            if (draft.entryId == null) "create" else "update",
            draft.entryId, draft.body(operationId, operationId, now, zone).toString(),
            apiJson.encodeToString(draft), draft.date, now.toInstant().toEpochMilli(),
        )
        dao.insert(write)
        write
    }

    suspend fun send(token: String, write: PendingNutritionWrite) {
        if (write.acknowledged) return
        val response = api.nutrition(token, write.kind, write.action, apiJson.parseToJsonElement(write.payload).jsonObject)
        check(!response.string("id").isNullOrBlank()) { "Paideuo did not confirm the save." }
        database.withTransaction {
            val draft = apiJson.decodeFromString<MealDraft>(write.draft)
            if (write.action == "create" && draft.plannedId == null) {
                draft.food?.bankId?.let { id ->
                    dao.rememberFood(RecentMealFood(write.origin, write.ownerId, id, System.currentTimeMillis()))
                    dao.trimRecent(write.origin, write.ownerId)
                }
            }
            dao.acknowledge(write.origin, write.ownerId, write.operationId)
            dao.trimAcknowledged(write.origin, write.ownerId)
        }
    }

    suspend fun failure(write: PendingNutritionWrite, message: String, rejected: Boolean) =
        dao.failure(write.origin, write.ownerId, write.operationId, message, rejected)
}

private fun NutritionFoodsListResponseItemsInnerData.asMealFood(id: String) =
    MealFood(title, serving.description, id, macros.asMealMacros())

private fun NutritionConsumedGetResponseDataSnapshot.asMealFood() =
    MealFood(title, serving.description, macros = macros.asMealMacros())

private fun NutritionConsumedGetResponseDataSnapshotMacros.asMealMacros() =
    listOf(calories, protein, carbohydrate, fat).zip(NutritionMacro.entries).mapNotNull { (amount, macro) ->
        amount?.let { macro.key to it }
    }.toMap()

private fun JsonObject.asMealEntry(kind: MealKind): MealEntry {
    val data = getValue("data").jsonObject
    // The generated nullable fields cannot distinguish a missing override from an explicit clear.
    val overrides = (data["overrides"] as? JsonObject).orEmpty().mapValues { (_, value) ->
        if (value == JsonNull) null else nutritionInput((value as JsonPrimitive).content.toDouble())
    }
    return when (kind) {
        MealKind.Planned -> {
            val entry = apiJson.decodeFromJsonElement<NutritionPlannedGetResponse>(this)
            val value = entry.data
            MealEntry(entry.id, kind, value.date, value.snapshot.asMealFood(), value.quantity, value.meal, overrides,
                canceled = value.canceled == true, order = value.order ?: 0, timezone = value.timezone)
        }
        MealKind.Logged -> {
            val entry = apiJson.decodeFromJsonElement<NutritionConsumedGetResponse>(this)
            val value = entry.data
            MealEntry(entry.id, kind, value.date, value.snapshot.asMealFood(), value.quantity, value.meal, overrides,
                plannedId = value.plannedId, consumedAt = value.consumedAt, timezone = value.timezone)
        }
    }
}
