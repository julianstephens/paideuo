package cloud.cyborgdev.paideuo

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Exercises Android's actual HTTP serialization against the canonical endpoints shared with
 * Plan and the web training log. The dispatcher models server persistence, not a second client.
 * A deployed PocketBase + browser/phone smoke test is still required.
 */
class CrossClientContractTest {
    private fun json(body: String) = MockResponse()
        .setHeader("Content-Type", "application/json")
        .setBody(body)

    @Test
    fun planPublishedDefinitionCanBeRecordedOnAndroidAndReadFromWebEndpoint() = runBlocking {
        val definition = PerformanceDefinition(
            id = "custom-definition", slug = "custom_protocol", version = 2,
            name = "Custom protocol", source = "user", ownerId = "owner",
            fields = listOf(
                PerformanceField("load", "Load", "number", true, unit = "kg"),
                PerformanceField("hold", "Hold", "duration", true),
                PerformanceField("grip", "Grip", "enum", true, choices = listOf("open", "half")),
                PerformanceField("notes", "Notes", "text", false),
            ),
        )
        val values = apiJson.parseToJsonElement(
            """{"load":12.5,"hold":15,"grip":"half","notes":"Steady"}"""
        ).jsonObject
        val write = PerformanceWrite(
            definitionId = definition.id,
            recordedAt = "2026-12-09T19:00:00Z",
            localDate = "2026-12-09",
            values = values,
            operationId = "android-operation-1",
        )
        val record = PerformanceRecord(
            id = "stored-record", definitionId = definition.id, definitionVersion = 2,
            definitionSnapshot = definition, recordedAt = write.recordedAt,
            localDate = write.localDate, values = values,
        )
        val requests = mutableListOf<RecordedRequest>()
        var submitted: PerformanceWrite? = null
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = synchronized(requests) {
                    requests.add(request)
                    when {
                        request.method == "GET" &&
                            request.path == "/api/paideuo/v1/performance-measurements/definitions" ->
                            json(apiJson.encodeToString(PerformanceCatalog(listOf(definition), 1)))
                        request.method == "POST" &&
                            request.path == "/api/paideuo/v1/performance-measurements/records" -> {
                            val incoming = apiJson.decodeFromString<PerformanceWrite>(request.body.readUtf8())
                            if (incoming.definitionId != definition.id) {
                                MockResponse().setResponseCode(400)
                            } else {
                                submitted = incoming
                                json(apiJson.encodeToString(record))
                            }
                        }
                        request.method == "GET" &&
                            request.path?.startsWith("/api/paideuo/v1/performance-measurements/records?") == true ->
                            json(apiJson.encodeToString(PerformanceRecords(
                                if (submitted == null) emptyList() else listOf(record)
                            )))
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }
            server.start()
            val api = createPaideuoApi(server.url("/").toString())
            val catalog = api.performanceDefinitions("token")
            assertEquals(definition, catalog.definitions.single())
            assertEquals(record, api.savePerformanceRecord("token", write))
            assertEquals(write, submitted)
            val read = api.performanceRecords("token", definition.id, null, null, 50)
            assertEquals(record, read.records.single())
            assertEquals(values, read.records.single().values)
            assertEquals(2, read.records.single().definitionVersion)
            assertTrue(requests.all { it.getHeader("Authorization") == "token" })
            assertTrue(requests.last().path!!.contains("definitionId=custom-definition"))
        }
    }

    @Test
    fun androidLoggedMealUsesConsumedResourceRatherThanPlannedResource() = runBlocking {
        val paths = mutableListOf<String>()
        MockWebServer().use { server ->
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    paths.add(request.path.orEmpty())
                    val body = apiJson.parseToJsonElement(request.body.readUtf8()).jsonObject
                    return when (request.path) {
                        "/api/paideuo/v1/nutrition/consumed/create" -> {
                            assertEquals("2026-12-09", body.getValue("data").jsonObject
                                .getValue("date").jsonPrimitive.content)
                            json("""{"id":"consumed-record"}""")
                        }
                        "/api/paideuo/v1/nutrition/consumed/list" ->
                            json("""{"items":[{"id":"consumed-record"}],"next":null}""")
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }
            server.start()
            val api = createPaideuoApi(server.url("/").toString())
            val data = apiJson.parseToJsonElement(
                """{"data":{"date":"2026-12-09","meal":"Dinner","quantity":1}}"""
            ).jsonObject
            assertEquals("consumed-record", api.nutrition("token", "consumed", "create", data)
                .getValue("id").jsonPrimitive.content)
            val rows = api.nutrition("token", "consumed", "list", JsonObject(emptyMap()))
            assertEquals("consumed-record", rows.getValue("items").let {
                it as kotlinx.serialization.json.JsonArray
            }.single().jsonObject.getValue("id").jsonPrimitive.content)
            assertEquals(listOf(
                "/api/paideuo/v1/nutrition/consumed/create",
                "/api/paideuo/v1/nutrition/consumed/list",
            ), paths)
        }
    }
}
