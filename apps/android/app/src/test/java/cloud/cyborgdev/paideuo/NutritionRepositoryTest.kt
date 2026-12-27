package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NutritionRepositoryTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val account = ExecutionAccount("https://example.test", "owner")
    private val date = LocalDate.parse("2026-12-09")
    private val food = MealFood("Rice bowl", "One bowl", "food12345678901", mapOf("calories" to 300.0))

    @Test
    fun interruptedLinkedSaveReplaysExactlyAfterDatabaseReopen() = runBlocking {
        val name = UUID.randomUUID().toString()
        try {
            MockWebServer().use { server ->
                server.start()
                val api = createPaideuoApi(server.url("/").toString())
                val draft = MealDraft(
                    date.plusDays(1).toString(), MealKind.Logged, "Dinner", "0.5", food,
                    mapOf("calories" to "178.125", "protein" to null), plannedId = "planned12345678",
                )
                val write = database(name).useDatabase { db ->
                    val repository = NutritionRepository(api, db)
                    val pending = repository.enqueue(account, draft)
                    server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
                    assertTrue(runCatching { repository.send("token", pending) }.isFailure)
                    assertEquals(pending, repository.pending(account).first().single())
                    pending
                }
                val first = checkNotNull(server.takeRequest(5, TimeUnit.SECONDS))
                assertEquals("/api/paideuo/v1/nutrition/consumed/create", first.path)
                val sent = apiJson.parseToJsonElement(first.body.readUtf8()).jsonObject
                val entry = sent.getValue("data").jsonObject
                assertEquals("planned12345678", entry.string("plannedId"))
                assertEquals("planned", entry.getValue("source").jsonObject.string("kind"))
                assertEquals("2026-12-10", entry.string("date"))
                assertEquals(JsonNull, entry.getValue("overrides").jsonObject["protein"])
                assertFalse(entry.getValue("overrides").jsonObject.containsKey("fat"))
                assertFalse(entry.containsKey("consumedAt"))

                database(name).useDatabase { db ->
                    val repository = NutritionRepository(api, db)
                    assertTrue(repository.pending(account.copy(ownerId = "other")).first().isEmpty())
                    assertTrue(repository.pending(account.copy(origin = "https://other.test")).first().isEmpty())
                    val restored = checkNotNull(repository.pending(account, write.operationId))
                    server.enqueue(MockResponse().setBody("""{"id":"eaten1234567890"}"""))
                    repository.send("token", restored)
                    assertEquals(restored.payload, checkNotNull(server.takeRequest(5, TimeUnit.SECONDS)).body.readUtf8())
                    assertTrue(repository.pending(account).first().isEmpty())
                    val acknowledged = repository.enqueue(account, draft.copy(quantity = "2"), operationId = write.operationId)
                    assertTrue(acknowledged.acknowledged)
                    assertEquals(restored.payload, acknowledged.payload)
                    repository.send("token", acknowledged)
                    assertEquals(2, server.requestCount)
                }
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun readsAllPagesAndKeepsPlannedAndConsumedTotalsSeparate() = runBlocking {
        val snapshot = """{"title":"Rice bowl","serving":{"description":"One bowl","size":1,"unit":"bowl"},"macros":{"calories":300}}"""
        fun row(id: String, extra: String = "") = """{"id":"$id","externalId":"client-$id","data":{
            "date":"$date","timezone":"UTC","meal":"Dinner","quantity":1,"source":{"kind":"bank","foodId":"food12345678901"},
            "snapshot":$snapshot,"createdBy":"user","updatedBy":"user"$extra}}"""
        val summary = """{"days":[{
            "date":"$date","target":{"active":false,"activationSource":null,"macros":null},
            "planned":{"entryCount":2,"macros":{"calories":{"subtotal":600,"knownCount":2}}},
            "consumed":{"entryCount":1,"macros":{"calories":{"subtotal":155,"knownCount":1}}},
            "projected":{"entryCount":2,"macros":{"calories":{"subtotal":455,"knownCount":2}}}
        }]}"""
        Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build().useDatabase { db ->
            MockWebServer().use { server ->
                server.dispatcher = object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        val payload = apiJson.parseToJsonElement(request.body.readUtf8()).jsonObject
                        val body = when (request.path?.substringAfter("/nutrition/")) {
                            "days/summary_range" -> {
                                assertEquals("true", payload.string("autoTargets"))
                                summary
                            }
                            "planned/list" -> if (payload.containsKey("after")) {
                                """{"items":[${row("second")}],"next":null}"""
                            } else """{"items":[${row("first")}],"next":"first"}"""
                            "consumed/list" -> """{"items":[${row("eaten", ""","plannedId":"first","overrides":{"protein":null}""")}],"next":null}"""
                            else -> error("Unexpected request: ${request.path}")
                        }
                        return MockResponse().setBody(body)
                    }
                }
                server.start()
                val repo = NutritionRepository(createPaideuoApi(server.url("/").toString()), db)
                val day = repo.day("token", date)
                assertEquals(listOf("first", "second"), day.planned.map { it.id })
                assertEquals("first", day.logged.single().plannedId)
                assertEquals(mapOf("protein" to null), day.logged.single().overrides)
                assertEquals(155.0, day.consumedTotals[NutritionMacro.Calories]?.subtotal)
                assertEquals(1, day.consumedCount)
                assertTrue(day.targets.isEmpty())
            }
        }
    }

    @Test
    fun mealsRouteReusesFreshDayAndExplicitRetryRefetchesAllThreeReads() = runBlocking {
        Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build().useDatabase { db ->
            MockWebServer().use { server ->
                server.dispatcher = object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        val body = when (request.path?.substringAfter("/nutrition/")) {
                            "days/summary_range" -> """{"days":[{"date":"$date","target":{"active":false,"activationSource":null,"macros":null},
                                "planned":{"entryCount":0,"macros":{}},"consumed":{"entryCount":0,"macros":{}},"projected":{"entryCount":0,"macros":{}}}]}"""
                            "planned/list", "consumed/list" -> """{"items":[],"next":null}"""
                            else -> error("Unexpected request: ${request.path}")
                        }
                        return MockResponse().setBody(body)
                    }
                }
                server.start()
                val repo = NutritionRepository(createPaideuoApi(server.url("/").toString()), db)
                val auth = SavedSession("token", "owner")
                val controller = MealsController(account.origin, repo, this, { auth }) { error("Expired") }
                controller.load(date)
                controller.load(date) // same in-flight date; do not restart the three requests
                withTimeout(10_000) { controller.day.first { it.day != null && !it.loading } }
                assertEquals(3, server.requestCount)
                controller.load(date)
                assertFalse(controller.day.value.loading)
                assertEquals(3, server.requestCount)
                controller.load(date, force = true)
                withTimeout(10_000) { controller.day.first { it.day != null && !it.loading } }
                assertEquals(6, server.requestCount)
                controller.reset()
            }
        }
    }

    @Test
    fun foodBankSearchPassesTheOpaqueCursorOnTheNextPage() = runBlocking {
        val data = """{"title":"Rice bowl","serving":{"description":"One bowl","size":1,"unit":"bowl"},"macros":{}}"""
        Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build().useDatabase { db ->
            MockWebServer().use { server ->
                server.enqueue(MockResponse().setBody("""{"items":[{"id":"first","externalId":"one","data":$data}],"next":"cursor"}"""))
                server.enqueue(MockResponse().setBody("""{"items":[{"id":"second","externalId":"two","data":$data}],"next":null}"""))
                val repo = NutritionRepository(createPaideuoApi(server.url("/").toString()), db)
                val first = repo.foods("token", " rice ", null)
                val second = repo.foods("token", "rice", first.next)
                assertEquals("first", first.foods.single().bankId)
                assertEquals("second", second.foods.single().bankId)
                assertNull(second.next)
                val initial = apiJson.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
                val next = apiJson.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
                assertEquals("rice", initial.string("search"))
                assertEquals("cursor", next.string("after"))
            }
        }
    }

    @Test
    fun standaloneLoggingKeepsTimeOnlyOnItsCivilDateAndEditsClearChangedDates() {
        val now = OffsetDateTime.parse("2026-12-09T11:30:00-05:00")
        val zone = ZoneId.of("America/New_York")
        val base = MealDraft(date.toString(), food = food)
        val data = base.body("op", "external", now, zone).getValue("data").jsonObject
        assertEquals("2026-12-09T11:30:00-05:00", data.string("consumedAt"))
        val edit = base.copy(date = date.plusDays(1).toString(), originalDate = date.toString(), entryId = "logged")
        assertEquals(JsonNull, edit.body("edit", "unused", now, zone).getValue("data").jsonObject["consumedAt"])
        val historical = base.copy(date = date.minusDays(1).toString()).body("old", "id", now, zone)
        assertNull(historical.getValue("data").jsonObject["consumedAt"])
        assertNull(nutritionDecimal("0.0005", 1000))
        assertEquals("100.000", mealAmount(NutritionMacro.Calories, food, nutritionDecimal("0.333", 1000),
            mapOf("calories" to "100.000")).toString())
    }

    @Test
    fun explicitConsumptionTimeSupportsHistoricalDatesAndClearing() {
        val zone = ZoneId.of("America/New_York")
        val now = OffsetDateTime.parse("2026-12-09T11:30:00-05:00")
        val draft = MealDraft("2026-12-08", food = food, consumptionTime = "08:15")
        fun data(value: MealDraft) = value.body("op", "external", now, zone).getValue("data").jsonObject
        assertEquals("2026-12-08T08:15:00-05:00", data(draft).string("consumedAt"))
        assertEquals("2026-12-08T08:15:00-05:00", data(draft.copy(plannedId = "planned")).string("consumedAt"))
        assertEquals(JsonNull, data(draft.copy(entryId = "logged", consumptionTime = ""))["consumedAt"])
        assertNull(data(draft.copy(consumptionTime = ""))["consumedAt"])
        assertNull(data(draft.copy(kind = MealKind.Planned))["consumedAt"])
        val saved = draft.copy(entryId = "logged", entryTimezone = "America/New_York",
            originalConsumedAt = "2026-12-08T13:15:00Z")
        assertEquals("2026-12-08T13:15:00Z", data(saved).string("consumedAt"))
        assertEquals("2026-12-09T08:15:00-05:00", data(saved.copy(date = "2026-12-09")).string("consumedAt"))
        assertFalse(draft.copy(date = "2026-03-08", consumptionTime = "02:30", entryTimezone = zone.id).validTime)
    }

    @Test
    fun oneOffFoodUsesInlineSnapshotWithoutBankId() {
        val now = OffsetDateTime.parse("2026-12-09T11:30:00-05:00")
        val zone = ZoneId.of("America/New_York")
        val inline = MealFood("Lunch bowl", "One bowl", macros = mapOf("protein" to 25.0, "fat" to 0.0),
            servingSize = 1.0, servingUnit = "bowl")
        val draft = MealDraft(date.toString(), food = inline, quantity = "2", consumptionTime = "08:15")
        for (kind in MealKind.entries) {
            val restored = apiJson.decodeFromString<MealDraft>(apiJson.encodeToString(draft.copy(kind = kind)))
            val data = restored.body("op", "external", now, zone).getValue("data").jsonObject
            val source = data.getValue("source").jsonObject
            assertEquals("inline", source.string("kind"))
            assertFalse(source.containsKey("foodId"))
            val snapshot = source.getValue("food").jsonObject
            assertEquals("Lunch bowl", snapshot.string("title"))
            assertEquals("bowl", snapshot.getValue("serving").jsonObject.string("unit"))
            assertFalse(snapshot.getValue("macros").jsonObject.containsKey("calories"))
            assertTrue(snapshot.getValue("macros").jsonObject.containsKey("fat"))
            assertEquals("2", data.getValue("quantity").toString())
            if (kind == MealKind.Logged) assertEquals("2026-12-09T08:15:00-05:00", data.string("consumedAt"))
            else assertFalse(data.containsKey("consumedAt"))
        }
        assertFalse(draft.copy(food = inline.copy(title = "")).valid)
        assertFalse(draft.copy(food = inline.copy(servingSize = -1.0)).valid)
        assertFalse(draft.copy(food = inline.copy(macros = mapOf("protein" to -1.0))).valid)
        val edit = draft.copy(entryId = "existing").body("edit", "unused", now, zone).getValue("data").jsonObject
        assertFalse(edit.containsKey("source"))
        val linked = draft.copy(plannedId = "planned").body("eat", "external", now, zone).getValue("data").jsonObject
        assertEquals("planned", linked.getValue("source").jsonObject.string("kind"))
    }

    private fun database(name: String) = Room.databaseBuilder(context, ScheduleDatabase::class.java, name).build()
}
