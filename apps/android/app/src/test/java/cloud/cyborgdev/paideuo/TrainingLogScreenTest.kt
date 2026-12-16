package cloud.cyborgdev.paideuo

import android.os.Looper
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsOwner
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.dp
import java.time.Duration
import java.time.LocalDate
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlinx.serialization.json.JsonObject
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowChoreographer

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w390dp-h844dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class TrainingLogScreenTest {
    @Test
    fun trainingLogEditorsKeepDatesAndGoogleHealthSourcesSeparate() {
        switchingCheckInDateDropsUnsavedEditsWhileTheNewEntryLoads()
        switchingProtocolsAndDatesNeverShowsAnotherSelectionPreviousResult()
        googleHealthReadingsAndWeightSuggestionLeaveManualRecoveryAlone()
    }

    private fun googleHealthReadingsAndWeightSuggestionLeaveManualRecoveryAlone() {
        val date = LocalDate.parse("2026-12-08")
        val saved = AtomicReference<JsonObject?>()
        val disabled = (recoveryCheckIn + nutritionCheckIn + checkInNotes).map { it.key }
            .filter { it !in setOf("morningWeightKg", "restingHeartRate") }
            .joinToString(",") { "\"$it\"" }
        val weight = """{"id":"scale-1","date":"$date","category":"weightImport","source":{"device":"Scale"},
            "value":70.25,"coverage":"complete","timezone":null,"measuredAt":"${date}T12:00:00Z","offsetSeconds":-18000}"""
        val sleeping = """{"id":"sleep-1","date":"$date","category":"sleep","source":{"device":"Fitbit Air"},
            "value":420,"coverage":"partial","timezone":null,"stageMinutes":{"REM":90}}"""
        val resting = """{"id":"rest-1","date":"$date","category":"restingHeartRate","source":{"device":"Fitbit Air"},
            "value":55,"coverage":"complete","timezone":null}"""
        MockWebServer().use { server ->
            server.dispatcher = responses { request ->
                val url = checkNotNull(request.requestUrl)
                when (url.encodedPath) {
                    "/api/paideuo/check-in-preferences" -> json(
                        """{"disabled":[$disabled],"hiddenCharts":[],"hiddenSummary":[],"durationUnit":"hours",
                            "planNutritionView":"dashboard","calendarMacroTolerance":{"withinPercent":7.5,"warningPercent":15}}""",
                    )
                    "/api/paideuo/check-ins" -> json("""[{"date":"$date","restingHeartRate":63}]""")
                    "/api/paideuo/v1/google-health/recovery" -> {
                        check(url.queryParameter("start") == "$date" && url.queryParameter("end") == "$date")
                        check(request.getHeader("Authorization") == "token")
                        json("""{"timezone":null,"days":{"$date":{"readings":[$sleeping,$resting],
                            "weight":$weight,"weightSuggestion":$weight,"weightExportState":null,
                            "availability":{"sleep":"available","restingHeartRate":"available","hrv":"no_reading","weightImport":"available"}}}}""")
                    }
                    "/api/paideuo/check-ins/$date" -> {
                        saved.set(apiJson.decodeFromString<JsonObject>(request.body.readUtf8()))
                        json("""{"date":"$date","restingHeartRate":63,"morningWeightKg":70.25,"weightSource":{
                            "readingId":"scale-1","date":"$date","measuredAt":"${date}T12:00:00Z",
                            "source":{"device":"Scale"},"timezone":null,"offsetSeconds":-18000}}""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
            val log = log(server)
            compose({ CheckInScreen(log, "owner", date) }) { screen ->
                screen.awaitText("7h 00m")
                screen.awaitText("55 BPM")
                screen.awaitText("Sleep stages")
                screen.click("Reading details  +")
                screen.awaitText("Sleep · 420 min asleep")
                screen.awaitText("Resting heart rate · 55 BPM")
                screen.awaitText("Heart rate variability · No reading")
                screen.awaitText("63")
                screen.click("Use Google Health weight · 70.25 kg")
                screen.awaitText("70.25")
                screen.click("Save check-in")
                screen.awaitText("Check-in saved.")
                assertEquals(
                    apiJson.decodeFromString<JsonObject>("""{"morningWeightKg":70.25,"googleHealthWeightId":"scale-1"}"""),
                    saved.get(),
                )
                assertFalse(screen.hasText("Use Google Health weight · 70.25 kg"))
                assertTrue(screen.hasText("63"))
            }
        }
    }

    private fun switchingCheckInDateDropsUnsavedEditsWhileTheNewEntryLoads() {
        val firstDay = LocalDate.parse("2026-12-08")
        val nextDay = firstDay.plusDays(1)
        val date = mutableStateOf(firstDay)
        val nextRequested = CountDownLatch(1)
        val releaseNext = CountDownLatch(1)
        val disabled = (recoveryCheckIn + nutritionCheckIn + checkInNotes).map { it.key }
            .filter { it !in setOf("readiness", "notes") }
            .joinToString(",") { "\"$it\"" }
        MockWebServer().use { server ->
            server.dispatcher = responses { request ->
                when (request.requestUrl?.encodedPath) {
                    "/api/paideuo/check-in-preferences" -> json(
                        """{"disabled":[$disabled],"hiddenCharts":[],"hiddenSummary":[],"durationUnit":"hours","planNutritionView":"dashboard","calendarMacroTolerance":{"withinPercent":7.5,"warningPercent":15}}""",
                    )
                    "/api/paideuo/check-ins" -> when (request.requestUrl?.queryParameter("start")) {
                        firstDay.toString() -> json("""[{"date":"$firstDay","readiness":1,"notes":"Old day baseline"}]""")
                        nextDay.toString() -> {
                            nextRequested.countDown()
                            check(releaseNext.await(10, TimeUnit.SECONDS))
                            json("""[{"date":"$nextDay","readiness":3,"notes":"New day baseline"}]""")
                        }
                        else -> MockResponse().setResponseCode(400)
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
            val log = log(server)
            try {
                compose({ CheckInScreen(log, "owner", date.value) }) { screen ->
                    screen.awaitText("Old day baseline")
                    screen.click("5")
                    screen.await { !screen.node("Save check-in").config.contains(SemanticsProperties.Disabled) }

                    date.value = nextDay
                    screen.await { nextRequested.count == 0L }
                    assertFalse(screen.hasText("Old day baseline"))
                    assertFalse(screen.hasText("Save check-in"))

                    releaseNext.countDown()
                    screen.awaitText("New day baseline")
                    assertTrue(screen.node("Save check-in").config.contains(SemanticsProperties.Disabled))
                    assertTrue(screen.node("3").config[SemanticsProperties.Selected])
                    assertFalse(screen.node("5").config[SemanticsProperties.Selected])
                }
            } finally {
                releaseNext.countDown()
            }
        }
    }

    private fun switchingProtocolsAndDatesNeverShowsAnotherSelectionPreviousResult() {
        val firstDay = LocalDate.parse("2026-12-08")
        val nextDay = firstDay.plusDays(1)
        val date = mutableStateOf(firstDay)
        val secondRequested = CountDownLatch(1)
        val releaseSecond = CountDownLatch(1)
        val nextRequested = CountDownLatch(1)
        val releaseNext = CountDownLatch(1)
        val first = definition("first", "First protocol")
        val second = definition("second", "Second protocol")
        MockWebServer().use { server ->
            server.dispatcher = responses { request ->
                val url = checkNotNull(request.requestUrl)
                when (url.encodedPath) {
                    "/api/paideuo/v1/performance-measurements/definitions" -> json("""{"definitions":[$first,$second],"schemaVersion":1}""")
                    "/api/paideuo/v1/performance-measurements/records" -> {
                        when (url.queryParameter("definitionId") to url.queryParameter("end")) {
                            "firstdef0000001" to firstDay.toString() -> attempt(first, firstDay, 11)
                            "seconddef000001" to firstDay.toString() -> {
                                secondRequested.countDown()
                                check(releaseSecond.await(10, TimeUnit.SECONDS))
                                attempt(second, firstDay, 22)
                            }
                            "seconddef000001" to nextDay.toString() -> {
                                nextRequested.countDown()
                                check(releaseNext.await(10, TimeUnit.SECONDS))
                                attempt(second, nextDay, 33)
                            }
                            else -> MockResponse().setResponseCode(400)
                        }
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
            val log = log(server)
            try {
                compose({ PerformanceScreen(log, "owner", date.value) {} }) { screen ->
                    screen.click("First protocol")
                    screen.awaitText("Result · 11")
                    screen.click("First protocol")
                    screen.click("Second protocol")
                    screen.await { secondRequested.count == 0L }
                    assertFalse(screen.hasText("Result · 11"))
                    releaseSecond.countDown()
                    screen.awaitText("Result · 22")

                    date.value = nextDay
                    screen.click("Second protocol")
                    screen.await { nextRequested.count == 0L }
                    assertFalse(screen.hasText("Result · 22"))
                    releaseNext.countDown()
                    screen.awaitText("Result · 33")
                }
            } finally {
                releaseSecond.countDown()
                releaseNext.countDown()
            }
        }
    }

    private fun definition(key: String, title: String): String {
        val id = if (key == "first") "firstdef0000001" else "seconddef000001"
        return """{"id":"$id","slug":"$key","version":1,"name":"$title",
            "description":"","status":"published",
            "fields":[{"key":"result","label":"Result","type":"duration","required":true}]}"""
    }

    private fun attempt(definition: String, date: LocalDate, value: Int): MockResponse {
        val id = if (definition.contains("firstdef0000001")) "firstdef0000001" else "seconddef000001"
        val record = """{"id":"attempt","definitionId":"$id","definitionVersion":1,
            "recordedAt":"${date}T15:00:00Z","localDate":"$date",
            "definitionSnapshot":$definition,"values":{"result":$value},"notes":""}"""
        return json("""{"records":[$record],"nextCursor":null,"hasMore":false}""")
    }

    private fun log(server: MockWebServer) =
        TrainingLog(createPaideuoApi(server.url("/").toString()), { SavedSession("token", "owner") }) {}

    private fun responses(respond: (RecordedRequest) -> MockResponse) = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest) = respond(request)
    }

    private fun json(body: String) =
        MockResponse().setHeader("Content-Type", "application/json").setBody(body)

    private fun compose(content: @Composable () -> Unit, test: (Screen) -> Unit) {
        ShadowChoreographer.setPaused(true)
        ShadowChoreographer.setFrameDelay(Duration.ofMillis(16))
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val activity = controller.get()
        activity.setContent {
            PaideuoTheme {
                Surface(Modifier.fillMaxSize()) {
                    Box(Modifier.padding(horizontal = 20.dp)) { content() }
                }
            }
        }
        try {
            test(Screen(activity.window.decorView))
        } finally {
            controller.pause().stop().destroy()
        }
    }

    private class Screen(private val decor: View) {
        fun awaitText(text: String) = await { hasText(text) }

        fun await(ready: () -> Boolean) {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (System.nanoTime() < deadline) {
                shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(48))
                decor.measure(
                    View.MeasureSpec.makeMeasureSpec(390, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(844, View.MeasureSpec.EXACTLY),
                )
                decor.layout(0, 0, 390, 844)
                if (ready()) return
                Thread.sleep(10)
            }
            error("Timed out waiting for Compose. Visible text and values: ${nodes().flatMap { it.labels() }}")
        }

        fun hasText(text: String) = nodes().any { text in it.labels() }

        fun node(text: String) = nodes().first { text in it.labels() }

        fun click(text: String) {
            awaitText(text)
            val target = nodes().first { text in it.labels() && it.config.contains(SemanticsActions.OnClick) }
            assertTrue(target.config[SemanticsActions.OnClick].action!!.invoke())
        }

        private fun nodes(): List<SemanticsNode> {
            // Dropdowns are attached to a separate window from the activity.
            val manager = Class.forName("android.view.WindowManagerGlobal")
            val global = manager.getMethod("getInstance").invoke(null)
            val windows = manager.getMethod("getWindowViews").invoke(global) as Iterable<*>
            return (listOf(decor) + windows.filterIsInstance<View>()).distinct()
                .flatMap(::owners).distinct().flatMap { flatten(it.rootSemanticsNode) }
        }

        private fun owners(view: View): List<SemanticsOwner> {
            val owner = view.javaClass.methods.firstOrNull { it.name == "getSemanticsOwner" }
                ?.invoke(view) as? SemanticsOwner
            val children = if (view is ViewGroup) {
                (0 until view.childCount).flatMap { owners(view.getChildAt(it)) }
            } else emptyList()
            return listOfNotNull(owner) + children
        }

        private fun flatten(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::flatten)

        private fun SemanticsNode.labels(): List<String> =
            config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } +
                listOfNotNull(config.getOrNull(SemanticsProperties.EditableText)?.text)
    }
}
