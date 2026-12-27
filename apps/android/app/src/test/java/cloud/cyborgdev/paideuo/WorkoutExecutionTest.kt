package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.util.UUID
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WorkoutExecutionTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val account = ExecutionAccount("https://paideuo.example", "owner")
    private val day = ScheduleDay(account.origin, account.ownerId, "2026-12-07")

    @Test
    fun outboundSectionTimingFitsWallIntervalsAndWorkoutActiveDuration() {
        fun section(id: String, start: Long, end: Long, active: Long?) =
            TimerSection("execution", id, SectionTarget.Component("warmup"), "Warm up",
                start, end, closedElapsedMs = active)

        // Monotonic durations can exceed wall-clock intervals after a clock adjustment.
        val sections = listOf(
            section("a", 1_000, 11_000, 12_000),
            section("b", 11_000, 21_000, 8_000),
            section("c", 21_000, 31_000, null),
        )
        assertEquals(listOf(10_000L, 5_000L, null),
            normalizedSectionActiveDurations(sections, 15_000))
        // Normal recordings retain their exact durations.
        assertEquals(listOf(6_000L, 4_000L),
            normalizedSectionActiveDurations(sections.take(2).mapIndexed { i, item ->
                item.copy(closedElapsedMs = if (i == 0) 6_000L else 4_000L)
            }, 20_000))
        assertEquals(listOf(0L), normalizedSectionActiveDurations(
            listOf(section("skew", 31_000, 30_000, 2_000)), 10_000))
    }

    @Test
    fun upgradesVersionOneAndPreservesTheCachedSchedule() = runBlocking {
        val name = UUID.randomUUID().toString()
        try {
            context.openOrCreateDatabase(name, Context.MODE_PRIVATE, null).use { old ->
                old.execSQL(
                    """CREATE TABLE CachedWorkout (
                        origin TEXT NOT NULL, ownerId TEXT NOT NULL, date TEXT NOT NULL,
                        sessionId TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL,
                        status TEXT NOT NULL, durationMin INTEGER, durationMax INTEGER,
                        description TEXT NOT NULL, notes TEXT NOT NULL,
                        PRIMARY KEY (origin, ownerId, date, sessionId))""",
                )
                old.execSQL(
                    "INSERT INTO CachedWorkout VALUES (?, ?, ?, 'session', 0, 'Saved', 'planned', 45, 60, '', '')",
                    arrayOf(day.origin, day.ownerId, day.date),
                )
                old.version = 1
            }
            database(name).useDatabase { db ->
                val workout = db.workouts().readDay(day.origin, day.ownerId, day.date).single()
                assertEquals("Saved", workout.title)
                assertNull(workout.prescriptionJson)
                assertNull(workout.revision)
                val repository = ExecutionRepository(db) { ExecutionTime(0, 0, 1) }
                assertTrue(runCatching { repository.open(account, "session", day.date) }.isFailure)
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun restoresAnActiveWorkoutAndItsEventsAfterDatabaseReopen() = runBlocking {
        val name = UUID.randomUUID().toString()
        var now = ExecutionTime(wallMs = 100_000, monotonicMs = 50_000, boot = 1)
        val clock = ExecutionClock { now }
        try {
            val execution = database(name).useDatabase { db ->
                val workouts = db.workouts()
                workouts.replaceDay(day, listOf(row(), row(sessionId = "other")))
                val repository = ExecutionRepository(db, clock)
                val ready = coroutineScope {
                    val first = async { repository.open(account, "session", day.date) }
                    val second = async { repository.open(account, "session", day.date) }
                    first.await().also { assertEquals(it.id, second.await().id) }
                }
                assertEquals(ExecutionState.ready, ready.state)
                assertTrue(runCatching { repository.open(account, "other", day.date) }.isFailure)
                val active = repository.transition(account, ready.id, ExecutionState.active)
                now = now.copy(wallMs = 102_000, monotonicMs = 52_000)
                repository.startSection(account, ready.id, "section", SectionTarget.Component("warmup"), "Warm up")
                repository.record(account, ready.id, "sample", now.wallMs, "rpm", JsonPrimitive(72))
                workouts.replaceDay(day, listOf(row().copy(revision = "rev-2", prescriptionJson = snapshot("Revised"))))
                workouts.clearAccount(day.origin, day.ownerId)
                active
            }

            now = ExecutionTime(wallMs = 111_000, monotonicMs = 500, boot = 2)
            database(name).useDatabase { db ->
                val repository = ExecutionRepository(db, clock)
                val restored = checkNotNull(repository.unfinished(account).first())
                assertEquals(execution, restored)
                assertEquals("rev-1", restored.revision)
                assertEquals("Original", restored.prescription.title)
                assertEquals("warmup", restored.prescription.components.single().key)
                assertEquals(11_000L, restored.elapsedAt(now))
                assertNull(repository.unfinished(account.copy(ownerId = "someone-else")).first())
                assertNull(repository.unfinished(account.copy(origin = "https://staging.example")).first())
                assertTrue(runCatching { repository.pending(account.copy(ownerId = "other"), restored.id) }.isFailure)

                assertNull(repository.sections(account, restored.id).single().stoppedAtMs)
                val paused = repository.transition(account, restored.id, ExecutionState.paused)
                assertEquals(paused, repository.transition(account, restored.id, ExecutionState.paused))
                val section = repository.sections(account, restored.id).single()
                assertEquals(SectionTarget.Component("warmup"), section.target)
                assertNull(section.stoppedAtMs)
                now = now.copy(wallMs = 121_000, monotonicMs = 10_500)
                assertEquals(11_000L, paused.elapsedAt(now))
                assertEquals(9_000L, section.elapsedAt(paused, now))
                repository.record(account, restored.id, "sample", now.wallMs, "rpm", JsonPrimitive(90))
                assertEquals(JsonPrimitive(72), repository.pending(account, restored.id).single().payload)
                repository.transition(account, restored.id, ExecutionState.active)
                now = now.copy(wallMs = 118_000, monotonicMs = 12_500)
                val finished = repository.transition(account, restored.id, ExecutionState.finished)
                assertEquals(13_000L, finished.elapsedMs)
                assertEquals(118_000L, repository.sections(account, restored.id).single().stoppedAtMs)
                assertNull(repository.unfinished(account).first())
                assertNotNull(repository.session(account, "session").first())
                assertEquals(1, repository.pending(account, restored.id).size)
                assertTrue(runCatching { repository.transition(account, restored.id, ExecutionState.active) }.isFailure)
                assertTrue(runCatching { repository.transition(account, restored.id, ExecutionState.synced) }.isFailure)
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun componentTransitionUsesOneBoundaryAndSurvivesProcessRecovery() = runBlocking {
        val name = UUID.randomUUID().toString()
        var now = ExecutionTime(wallMs = 100_000, monotonicMs = 50_000, boot = 1)
        try {
            val id = database(name).useDatabase { db ->
                db.workouts().replaceDay(day, listOf(row()))
                val repository = ExecutionRepository(db) { now }
                val execution = repository.open(account, "session", day.date)
                repository.transition(account, execution.id, ExecutionState.active)
                repository.startSection(account, execution.id, "strength", SectionTarget.Component("strength"), "Strength")
                now = now.copy(wallMs = 161_000, monotonicMs = 111_000)
                val cycling = repository.startSection(
                    account, execution.id, "cycling", SectionTarget.Component("cycling"), "Cycling",
                    previousSectionId = "strength",
                )
                assertEquals(61_000L, cycling.workoutElapsedAtStartMs)
                assertEquals(
                    cycling,
                    repository.startSection(
                        account, execution.id, "cycling", SectionTarget.Component("cycling"), "Cycling",
                        previousSectionId = "strength",
                    ),
                )
                assertTrue(runCatching {
                    repository.startSection(
                        account, execution.id, "extra", SectionTarget.Component("extra"), "Extra",
                        previousSectionId = "strength",
                    )
                }.isFailure)
                execution.id
            }

            // The wall clock changes while the app is away. The same-boot monotonic clock still advances.
            now = now.copy(wallMs = 90_000, monotonicMs = 146_000)
            database(name).useDatabase { db ->
                val repository = ExecutionRepository(db) { now }
                val recovered = checkNotNull(repository.unfinished(account).first())
                val (strength, cycling) = repository.sections(account, id)
                assertEquals(ExecutionState.active, recovered.state)
                assertEquals(96_000L, recovered.elapsedAt(now))
                assertEquals(cycling.startedAtMs, strength.stoppedAtMs)
                assertEquals(cycling, repository.openSection(account, id).first())
                assertEquals(35_000L, cycling.elapsedAt(recovered, now))
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun resetDiscardsAnUnfinishedAttemptAndKeepsTheScheduledWorkout() = runBlocking {
        Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build().useDatabase { db ->
            db.workouts().replaceDay(day, listOf(row()))
            val repository = ExecutionRepository(db) { ExecutionTime(100_000, 50_000, 1) }
            for (state in listOf(ExecutionState.active, ExecutionState.paused)) {
                val execution = repository.open(account, "session", day.date)
                assertEquals(ExecutionState.ready, execution.state)
                repository.transition(account, execution.id, ExecutionState.active)
                repository.startSection(account, execution.id, "section", SectionTarget.Component("warmup"), "Warm up")
                repository.record(account, execution.id, "sample", 100_000, "rpm", JsonPrimitive(72))
                repository.transition(account, execution.id, state)

                repository.reset(account.copy(ownerId = "other"), execution.id)
                assertNotNull(repository.unfinished(account).first())
                repository.reset(account, execution.id)
                assertNull(repository.session(account, "session").first())
                assertNull(repository.unfinished(account).first())
                assertTrue(db.executions().sections(execution.id).isEmpty())
                assertTrue(db.executions().pending(execution.id).isEmpty())
                assertEquals(listOf(row()), db.workouts().readDay(day.origin, day.ownerId, day.date))

                val fresh = repository.open(account, "session", day.date)
                assertTrue(fresh.id != execution.id)
                assertEquals(0L, fresh.elapsedMs)
                repository.reset(account, execution.id)
                assertEquals(fresh, repository.unfinished(account).first())
            }
            val execution = checkNotNull(repository.unfinished(account).first())
            repository.transition(account, execution.id, ExecutionState.active)
            val finished = repository.transition(account, execution.id, ExecutionState.finished)
            assertTrue(runCatching { repository.reset(account, execution.id) }.isFailure)
            assertEquals(finished, repository.session(account, "session").first())
        }
    }

    @Test
    fun pausesAnExpiredTimerAndPreservesSetsSamplesAndSectionsForReview() = runBlocking {
        val start = 100_000L
        var now = ExecutionTime(wallMs = start, monotonicMs = 50_000, boot = 1)
        val prescription = """{
            "title":"Mixed workout","sessionType":"conditioning","description":"","notes":"",
            "plannedDurationMin":45,"plannedIntensity":null,"components":[
              {"key":"squat","name":"Squat","instructions":"","durationMin":null,
              "classification":"strength","targets":{"sets":1}},
              {"key":"warmup","name":"Walk","instructions":"","durationMin":null,
              "classification":"aerobic","samplingProtocol":{"kind":"walking","intervalMinutes":5}}
            ]
        }"""
        Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build().useDatabase { db ->
            db.workouts().replaceDay(day, listOf(row().copy(prescriptionJson = prescription)))
            val repository = ExecutionRepository(db) { now }
            val workout = repository.open(account, "session", day.date)
            repository.transition(account, workout.id, ExecutionState.active, selectForExecution = true)
            val set = StrengthSet(60.0, "kg", "5", 7.0)
            repository.recordSet(account, workout.id, 0, 0, set, "set-a")
            repository.startSection(account, workout.id, "walk", SectionTarget.Component("warmup"), "Walk")
            now = now.copy(wallMs = now.wallMs + 300_000, monotonicMs = now.monotonicMs + 300_000)
            val sample = apiJson.parseToJsonElement(
                """{"componentKey":"warmup","sectionId":"walk","talk":"POS","sectionStartedAt":$start,
                    "elapsedSeconds":300,"cueSeconds":300}""",
            )
            repository.record(account, workout.id, "sample", now.wallMs, "aerobic_sample", sample)

            now = ExecutionTime(start + EXECUTION_EXPIRY_MS - 1, 50_000 + EXECUTION_EXPIRY_MS - 1, 1)
            assertFalse(repository.expireIfStale(account, workout.id))
            now = now.copy(wallMs = now.wallMs + 10_000, monotonicMs = now.monotonicMs + 10_000)
            assertFalse(repository.expireIfStale(account.copy(ownerId = "other"), workout.id))
            assertTrue(repository.expireIfStale(account, workout.id))
            val paused = checkNotNull(repository.unfinished(account).first())
            assertEquals(ExecutionState.paused, paused.state)
            assertEquals(EXECUTION_EXPIRY_MS, paused.elapsedAt(now))
            assertEquals(start + EXECUTION_EXPIRY_MS, paused.progress.autoPausedAtMs)
            assertEquals(listOf(set), paused.progress.component(0).sets)
            assertEquals(sample, repository.pending(account, workout.id).single().payload)
            val sections = repository.sections(account, workout.id)
            assertEquals(2, sections.size)
            assertEquals(start + EXECUTION_EXPIRY_MS, sections.last().stoppedAtMs)

            now = now.copy(wallMs = now.wallMs + EXECUTION_EXPIRY_MS * 2)
            assertFalse(repository.expireIfStale(account, workout.id))
            repository.beginReview(account, workout.id)
            repository.saveReview(account, workout.id, WorkoutReviewEdits(
                mapOf(0 to paused.progress.component(0), 1 to ComponentProgress(status = ComponentStatus.Skipped)),
                "", emptyMap(),
            ))
            val finished = checkNotNull(repository.read(account, workout.id))
            assertEquals(sections.last().stoppedAtMs, finished.finishedAtMs)
            val payload = repository.prepareSync(account, workout.id)
            val completion = payload.getValue("completion").jsonObject
            assertEquals(1, completion.getValue("aerobicMeasurements").jsonArray.size)
            assertEquals(1, payload.getValue("componentResults").jsonArray.first().jsonObject
                .getValue("strengthSets").jsonArray.size)

            db.workouts().replaceDay(day, listOf(row(sessionId = "paused")))
            val ordinary = repository.open(account, "paused", day.date)
            repository.transition(account, ordinary.id, ExecutionState.active)
            repository.transition(account, ordinary.id, ExecutionState.paused)
            now = now.copy(wallMs = now.wallMs + EXECUTION_EXPIRY_MS * 2)
            assertFalse(repository.expireIfStale(account, ordinary.id))
            repository.transition(account, ordinary.id, ExecutionState.active, selectForExecution = true)
            assertFalse(repository.expireIfStale(account, ordinary.id))
        }
    }

    @Test
    fun scheduleRefreshStoresTheCompletePrescriptionAndRevision() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(
                MockResponse().setHeader("Content-Type", "application/json").setBody(
                    """[{
                        "id":"session","scheduledDate":"${day.date}","originalDate":"${day.date}",
                        "timezone":"UTC","manuallyMoved":false,"programId":null,"programName":null,
                        "status":"planned","revision":"rev-1","completion":null,"componentResults":[],
                        "sessionLoad":null,"prescription":${snapshot("Original")}
                    }]""",
                ),
            )
            Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build().useDatabase { db ->
                val schedule = ScheduleRepository(createPaideuoApi(server.url("/").toString()), db.workouts())
                schedule.refresh(day, "token")
                val executions = ExecutionRepository(db) { ExecutionTime(0, 0, 1) }
                val execution = executions.open(account, "session", day.date)
                assertEquals("rev-1", execution.revision)
                val component = execution.prescription.components.single()
                assertEquals("Warm up", component.name)
                assertEquals(5, component.samplingProtocol?.intervalMinutes)
                val savedSnapshot = apiJson.parseToJsonElement(execution.prescriptionJson).jsonObject
                assertEquals(JsonPrimitive(true), savedSnapshot["futureField"])

                server.enqueue(MockResponse().setBody("""[{
                    "id":"session","scheduledDate":"${day.date}","originalDate":"${day.date}",
                    "timezone":"UTC","manuallyMoved":false,"programId":null,"programName":null,
                    "status":"completed","revision":"rev-2","completion":null,"sessionLoad":null,
                    "prescription":${snapshot("Original")},
                    "componentExecutions":[{"componentKey":"warmup","status":"modified","resolvedAt":1700000000000,"reason":"Changed pace"}],
                    "componentResults":[{"componentKey":"warmup","load":null,"sets":1,"reps":null,
                    "rpe":null,"durationMin":null,"rounds":null,"runningMin":null,"walkingMin":null,
                    "continuousBoutMin":null,"aerobicModality":null,"notes":"","observation":null,
                    "strengthSets":[{"setNumber":3,"load":{"value":65,"unit":"kg"},"reps":"4",
                    "rpe":8,"recordedAt":null},{"setNumber":4,"load":null,"reps":"6","rpe":null,
                    "recordedAt":null}]}]
                }]"""))
                schedule.refresh(day, "token")
                val cached = schedule.cached(day).single()
                val result = checkNotNull(cached.recordedStrengthProgress(execution.prescription.components)).component(0)
                assertEquals(ComponentOutcome(ComponentOutcomeStatus.Modified, 1700000000000, "Changed pace"), result.outcome)
                assertEquals(listOf(2, 3), result.records.map { it.ordinal })
                assertEquals(listOf(StrengthSet(65.0, "kg", "4", 8.0), StrengthSet(null, null, "6", null)), result.sets)
            }
        }
    }

    @Test
    fun migratesLegacySectionsAndMeasurements() = runBlocking {
        val name = UUID.randomUUID().toString()
        try {
            context.openOrCreateDatabase(name, Context.MODE_PRIVATE, null).use { old ->
                old.execSQL("""CREATE TABLE CachedWorkout (
                    origin TEXT NOT NULL, ownerId TEXT NOT NULL, date TEXT NOT NULL,
                    sessionId TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL,
                    status TEXT NOT NULL, durationMin INTEGER, durationMax INTEGER,
                    description TEXT NOT NULL, notes TEXT NOT NULL, prescriptionJson TEXT, revision TEXT,
                    PRIMARY KEY (origin, ownerId, date, sessionId))""")
                executionSchema.forEach { old.execSQL(it) }
                old.execSQL("ALTER TABLE TimerSection ADD COLUMN workoutElapsedAtStartMs INTEGER")
                old.execSQL(
                    "INSERT INTO WorkoutExecution VALUES ('legacy', ?, ?, 'session', ?, ?, 'rev', " +
                        "'paused', 5000, 1000, NULL, NULL, NULL, NULL)",
                    arrayOf(day.origin, day.ownerId, day.date, snapshot("Legacy")),
                )
                old.execSQL(
                    "INSERT INTO TimerSection VALUES ('legacy', 'old', ?, 'Warm up', 1000, NULL, 0)",
                    arrayOf("""{"kind":"component","key":"warmup"}"""),
                )
                old.execSQL("INSERT INTO PendingMeasurement VALUES ('legacy', 'old:5', 6000, 'rpm', '72', 1)")
                old.version = 3
            }
            database(name).useDatabase { db ->
                val now = ExecutionTime(20_000, 20_000, 1)
                val repository = ExecutionRepository(db) { now }
                val execution = checkNotNull(repository.unfinished(account).first())
                val section = repository.sections(account, execution.id).single()
                assertEquals(0, section.componentPosition(execution.prescription.components))
                assertEquals(5_000L, section.elapsedAt(execution, now))
                val withoutOffset = section.copy(workoutElapsedAtStartMs = null)
                assertEquals(5_000L, withoutOffset.elapsedAt(execution, now.copy(wallMs = 90_000)))
                assertNull(section.closedElapsedMs)
                assertEquals(JsonPrimitive(72), repository.pending(account, execution.id).single().payload)
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun restoresSetsAndRestAndSavesReviewedWorkAtomically() = runBlocking {
        val name = UUID.randomUUID().toString()
        var now = ExecutionTime(100_000, 50_000, 1)
        val clock = ExecutionClock { now }
        val set = StrengthSet(135.0, "lb", "5", 7.0)
        try {
            val id = database(name).useDatabase { db ->
                val prescription = """{
                    "title":"Strength and cardio","sessionType":"strength","description":"","notes":"",
                    "plannedDurationMin":30,"plannedIntensity":null,
                    "components":[
                        {"name":"Squat","instructions":"","durationMin":null,"classification":"strength",
                         "targets":{"sets":3,"rest_seconds":120}},
                        {"key":"cycle","name":"Cycling","instructions":"","durationMin":5,"classification":"aerobic"}
                    ]
                }"""
                db.workouts().replaceDay(day, listOf(row().copy(prescriptionJson = prescription)))
                val repository = ExecutionRepository(db, clock)
                val ready = repository.open(account, "session", day.date)
                repository.transition(account, ready.id, ExecutionState.active, selectForExecution = true)
                assertEquals(0, repository.sections(account, ready.id).single().position)
                now = ExecutionTime(110_000, 60_000, 1)
                coroutineScope {
                    repeat(2) { async { repository.recordSet(account, ready.id, 0, 0, set) } }
                }
                repository.transition(account, ready.id, ExecutionState.paused)
                ready.id
            }
            now = ExecutionTime(250_000, 200_000, 1)
            database(name).useDatabase { db ->
                val repository = ExecutionRepository(db, clock)
                val paused = checkNotNull(repository.unfinished(account).first())
                assertEquals(listOf(set), paused.progress.component(0).sets)
                assertNull(paused.progress.component(0).draft)
                assertEquals(120_000L, checkNotNull(paused.progress.restUntilMs) - paused.elapsedAt(now))
                repository.transition(account, id, ExecutionState.active, selectForExecution = true)
                assertTrue(runCatching { repository.recordSet(account, id, 0, 1, set) }.isFailure)
                repository.endRest(account, id)
                now = ExecutionTime(255_000, 205_000, 1)
                repository.recordSet(account, id, 0, 1, set)
                assertEquals(ComponentStatus.Pending, repository.unfinished(account).first()?.progress?.component(0)?.status)
                repository.completeComponent(account, id, 0)
                val strength = repository.sections(account, id).single()
                assertEquals(15_000L, strength.closedElapsedMs)
                repository.selectComponent(account, id, 1)
                assertEquals(1, repository.sections(account, id).size)
                repository.startComponent(account, id, 1)
                repository.startComponent(account, id, 1)
                val sample = JsonObject(mapOf("componentKey" to JsonPrimitive("cycle"), "watts" to JsonPrimitive(80)))
                repository.record(account, id, "sample", now.wallMs, "aerobic_sample", sample)
                repository.record(account, id, "sample", now.wallMs, "aerobic_sample", sample)
                repository.beginReview(account, id)
                val corrected = JsonObject(sample + ("watts" to JsonPrimitive(85)))
                val edits = WorkoutReviewEdits(
                    mapOf(0 to ComponentProgress(listOf(set, set.copy(rpe = 8.0)), ComponentStatus.Complete),
                        1 to ComponentProgress(status = ComponentStatus.Skipped)),
                    "Finished offline", mapOf("sample" to corrected),
                )
                assertTrue(runCatching {
                    repository.saveReview(account, id, edits.copy(measurements = edits.measurements + ("missing" to sample)))
                }.isFailure)
                assertEquals(sample, repository.pending(account, id).single().payload)
                assertEquals(ExecutionState.paused, repository.session(account, "session").first()?.state)
                repository.saveReview(account, id, edits)
                repository.saveReview(account, id, edits)
                assertNull(repository.unfinished(account).first())
                val finished = checkNotNull(repository.session(account, "session").first())
                assertEquals(ExecutionState.finished, finished.state)
                assertEquals(edits.notes, finished.progress.notes)
                assertEquals(edits.components.getValue(0).sets, finished.progress.component(0).sets)
                assertEquals(paused.progress.component(0).records.first(), finished.progress.component(0).records.first())
                assertEquals(ComponentStatus.Skipped, finished.progress.component(1).status)
                assertEquals(corrected, repository.pending(account, id).single().payload)
                assertEquals(2, repository.sections(account, id).size)
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun lastPrescribedSetAdvancesToNextExerciseWithoutExtraPress() = runBlocking {
        val name = UUID.randomUUID().toString()
        val workout = """{
            "title":"Gym session","sessionType":"strength","description":"","notes":"",
            "plannedDurationMin":30,"plannedIntensity":null,
            "components":[
                {"key":"pull","name":"Pull-ups","classification":"strength","instructions":"","durationMin":null,"durationMin":null,
                 "targets":{"sets":2,"reps":"5"}},
                {"key":"squat","name":"Squats","classification":"strength","instructions":"","durationMin":null,"durationMin":null,
                 "targets":{"sets":2,"reps":"5"}}
            ]
        }"""
        try {
            database(name).useDatabase { db ->
                db.workouts().replaceDay(day, listOf(row().copy(prescriptionJson = workout)))
                val repository = ExecutionRepository(db) { ExecutionTime(100_000, 50_000, 1) }
                val ready = repository.open(account, "session", day.date)
                repository.transition(account, ready.id, ExecutionState.active, selectForExecution = true)
                val bodyweight = StrengthSet(null, null, "5", null)
                repository.recordSet(account, ready.id, 0, 0, bodyweight, "set-one")
                val midway = checkNotNull(repository.unfinished(account).first()).progress
                assertEquals(0, midway.selected)
                assertEquals(1, midway.component(0).sets.size)
                repository.recordSet(account, ready.id, 0, 1, bodyweight, "set-two")
                val progressed = checkNotNull(repository.unfinished(account).first()).progress
                assertEquals(1, progressed.selected)
                assertEquals(ComponentStatus.Complete, progressed.component(0).status)
                assertEquals(2, progressed.component(0).sets.size)
                assertEquals(0, progressed.component(1).sets.size)
                assertEquals(ComponentStatus.Pending, progressed.component(1).status)
                // Replayed notification/event must never produce an additional set.
                assertTrue(runCatching {
                    repository.recordSet(account, ready.id, 0, 1, bodyweight, "set-two")
                }.isFailure)
                assertEquals(2, checkNotNull(repository.unfinished(account).first())
                    .progress.component(0).sets.size)
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun finishingPartialExerciseAdvancesButDoesNotInventRecordedSets() = runBlocking {
        val name = UUID.randomUUID().toString()
        val workout = """{
            "title":"Gym session","sessionType":"strength","description":"","notes":"",
            "plannedDurationMin":30,"plannedIntensity":null,
            "components":[
                {"key":"pull","name":"Pull-ups","classification":"strength","instructions":"","durationMin":null,"durationMin":null,
                 "targets":{"sets":2,"reps":"5"}},
                {"key":"cycle","name":"Bike","classification":"aerobic","instructions":"","durationMin":10}
            ]
        }"""
        try {
            database(name).useDatabase { db ->
                db.workouts().replaceDay(day, listOf(row().copy(prescriptionJson = workout)))
                val repository = ExecutionRepository(db) { ExecutionTime(100_000, 50_000, 1) }
                val ready = repository.open(account, "session", day.date)
                repository.transition(account, ready.id, ExecutionState.active, selectForExecution = true)
                repository.recordSet(account, ready.id, 0, 0, StrengthSet(null, null, "5", null), "only-set")
                repository.completeComponent(account, ready.id, 0)
                val progress = checkNotNull(repository.unfinished(account).first()).progress
                assertEquals(1, progress.selected)
                assertEquals(ComponentStatus.Complete, progress.component(0).status)
                assertEquals(1, progress.component(0).sets.size)
                assertEquals(0, progress.component(1).sets.size)
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun recordsCorrectsAndRecoversStrengthSetDrafts() = runBlocking {
        val name = UUID.randomUUID().toString()
        var now = ExecutionTime(100_000, 50_000, 1)
        val clock = ExecutionClock { now }
        val first = StrengthSet(135.0, "lb", "5", 7.0)
        try {
            val id = database(name).useDatabase { db ->
                val prescription = """{
                    "title":"Strength basics","sessionType":"strength","description":"","notes":"",
                    "plannedDurationMin":30,"plannedIntensity":null,
                    "components":[
                        {"name":"Back Squat","instructions":"","durationMin":null,"classification":"strength",
                         "targets":{"sets":5,"reps":"5","load":{"value":100.0,"unit":"lb"},"rest_seconds":60}},
                        {"name":"Bench","instructions":"","durationMin":null,"classification":"strength",
                         "targets":{"reps":"8"}}
                    ]
                }"""
                db.workouts().replaceDay(day, listOf(row().copy(prescriptionJson = prescription)))
                val repository = ExecutionRepository(db, clock)
                val ready = repository.open(account, "session", day.date)
                repository.transition(account, ready.id, ExecutionState.active, selectForExecution = true)

                repository.saveSetDraft(account, ready.id, 0, StrengthSetDraft(0, load = "135", reps = "5", rpe = "7"))
                now = ExecutionTime(110_000, 60_000, 1)
                coroutineScope {
                    repeat(2) { async { repository.recordSet(account, ready.id, 0, 0, first) } }
                }
                repository.recordSet(account, ready.id, 0, 0, first.copy(load = 999.0))
                val logged = checkNotNull(repository.unfinished(account).first()).progress.component(0)
                assertEquals(listOf(first), logged.sets)
                assertNull(logged.draft)

                repository.editSet(account, ready.id, 0, 0, first.copy(load = 140.0))
                assertTrue(runCatching { repository.editSet(account, ready.id, 0, 1, first) }.isFailure)
                repository.saveSetDraft(account, ready.id, 0, StrengthSetDraft(1, load = "150", reps = ""))
                repository.endRest(account, ready.id)
                repository.selectComponent(account, ready.id, 1)
                repository.transition(account, ready.id, ExecutionState.paused)
                ready.id
            }

            now = ExecutionTime(200_000, 150_000, 1)
            database(name).useDatabase { db ->
                val repository = ExecutionRepository(db, clock)
                val restored = checkNotNull(repository.unfinished(account).first())
                assertEquals(ExecutionState.paused, restored.state)
                assertEquals(1, restored.progress.selected)
                val squat = restored.progress.component(0)
                assertEquals(listOf(first.copy(load = 140.0)), squat.sets)
                assertEquals(ComponentStatus.Pending, squat.status)
                assertEquals(StrengthSetDraft(1, load = "150", reps = ""), squat.draft)
                val open = repository.sections(account, restored.id).single { it.stoppedAtMs == null }
                assertEquals(1, open.position)
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun persistsSparseStrengthHistoryAndRetriesTheSameCompletion() = runBlocking {
        val name = UUID.randomUUID().toString()
        var now = ExecutionTime(1_796_695_200_000, 1_000, 1)
        val base = StrengthSet(115.0, "lb", "5", 7.0)
        val prescription = """{
            "title":"Strength Basics","sessionType":"strength","description":"","notes":"",
            "plannedDurationMin":30,"plannedIntensity":null,
            "components":[{"key":"squat","name":"Back Squat","instructions":"","durationMin":null,
            "classification":"strength","targets":{"sets":5,"reps":"5"}}]
        }"""
        try {
            val id = database(name).useDatabase { db ->
                db.workouts().replaceDay(day, listOf(row().copy(prescriptionJson = prescription, timezone = "America/New_York")))
                val repository = ExecutionRepository(db) { now }
                val ready = repository.open(account, "session", day.date)
                repository.transition(account, ready.id, ExecutionState.active, selectForExecution = true)
                repository.recordSet(account, ready.id, 0, 2, base, "third")
                repository.recordSet(account, ready.id, 0, 0, base, "first")
                repository.recordSet(account, ready.id, 0, 1, base, "second")
                repository.recordSet(account, ready.id, 0, 1, base, "second")
                ready.id
            }
            now = now.copy(wallMs = now.wallMs + 180_000, monotonicMs = now.monotonicMs + 180_000)
            database(name).useDatabase { db ->
                val repository = ExecutionRepository(db) { now }
                val resumed = checkNotNull(repository.unfinished(account).first())
                assertEquals(listOf("first", "second", "third"), resumed.progress.component(0).records.map { it.id })
                repository.deleteSet(account, id, 0, "second")
                assertEquals(1, repository.unfinished(account).first()?.progress?.component(0)?.nextOrdinal)
                repository.recordSet(account, id, 0, 1, base.copy(load = 125.0), "replacement")
                repository.recordSet(account, id, 0, 3, base.copy(load = 135.0), "fourth")
                repository.recordSet(account, id, 0, 4, base.copy(load = 145.0), "fifth")
                repository.beginReview(account, id)
                val review = checkNotNull(repository.unfinished(account).first()).progress
                repository.saveReview(account, id, WorkoutReviewEdits(review.components, "Saved offline", emptyMap()))
                val payload = repository.prepareSync(account, id)
                assertEquals(payload, repository.prepareSync(account, id))
                val result = payload.getValue("componentResults").jsonArray.single().jsonObject
                assertEquals(JsonPrimitive(5), result["sets"])
                assertEquals(JsonPrimitive("5"), result["reps"])
                assertNull(result["load"])
                val details = result.getValue("strengthSets").jsonArray.map { it.jsonObject }
                assertEquals(listOf("1", "2", "3", "4", "5"), details.map { it.string("setNumber") })
                assertEquals(listOf("115.0", "125.0", "115.0", "135.0", "145.0"),
                    details.map { it.getValue("load").jsonObject.string("value") })
                val legacyPayload = JsonObject(payload + ("componentResults" to JsonArray(
                    listOf(JsonObject(result - "strengthSets")),
                )))
                val pending = checkNotNull(repository.read(account, id))
                db.executions().update(pending.withProgress(pending.progress.copy(syncPayload = legacyPayload)))
                assertEquals(legacyPayload, repository.prepareSync(account, id))
                assertTrue(repository.markSynced(account, id, legacyPayload, "before-details"))
                val upgraded = repository.prepareSync(account, id)
                assertEquals("edit-completion", upgraded.string("action"))
                assertEquals("before-details", upgraded.string("revision"))
                assertEquals(result, upgraded.getValue("componentResults").jsonArray.single())
                repository.markSynced(account, id, upgraded, "new-revision")

                val synced = checkNotNull(repository.session(account, "session").first())
                assertFalse(synced.needsStrengthSetSync)
                val oldSynced = synced.withProgress(synced.progress.copy(strengthSetsSynced = false))
                db.executions().update(oldSynced)
                assertTrue(oldSynced.needsStrengthSetSync)
                val backfill = repository.prepareSync(account, id)
                assertEquals("edit-completion", backfill.string("action"))
                assertEquals(result, backfill.getValue("componentResults").jsonArray.single())
                repository.markSynced(account, id, backfill, "new-revision")
                assertEquals(5, synced.progress.component(0).sets.size)
                repository.beginReview(account, id)
                repository.saveReview(account, id, WorkoutReviewEdits(synced.progress.components, "Updated", emptyMap()))
                val edit = repository.prepareSync(account, id)
                assertEquals(JsonPrimitive("edit-completion"), edit["action"])
                assertEquals(JsonPrimitive("new-revision"), edit["revision"])
                repository.beginReview(account, id)
                repository.saveReview(account, id, WorkoutReviewEdits(synced.progress.components, "Latest notes", emptyMap()))
                assertEquals(edit, repository.prepareSync(account, id))
                assertTrue(repository.markSynced(account, id, edit, "second-revision"))
                val latest = repository.prepareSync(account, id)
                assertEquals(JsonPrimitive("second-revision"), latest["revision"])
                assertEquals(JsonPrimitive("Latest notes"), latest["completion"]?.jsonObject?.get("notes"))
                repository.flagSyncConflict(account, id, "remote-revision", completed = true)
                assertTrue(runCatching { repository.prepareSync(account, id) }.isFailure)
                repository.acceptSyncConflict(account, id)
                assertEquals(JsonPrimitive("remote-revision"), repository.prepareSync(account, id)["revision"])
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun notificationPauseIgnoresAnEarlierRunOfTheSameWorkout() = runBlocking {
        var now = ExecutionTime(100_000, 50_000, 1)
        Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build().useDatabase { db ->
            db.workouts().replaceDay(day, listOf(row()))
            val repository = ExecutionRepository(db) { now }
            val id = repository.open(account, "session", day.date).id
            val first = repository.transition(account, id, ExecutionState.active)
            repository.transition(account, id, ExecutionState.paused)
            now = now.copy(wallMs = 140_000, monotonicMs = 90_000)
            val current = repository.transition(account, id, ExecutionState.active)

            repository.pauseFromNotification(account, id, checkNotNull(first.activeMonotonicMs))
            assertEquals(ExecutionState.active, repository.read(account, id)?.state)
            repository.pauseFromNotification(account.copy(ownerId = "other"), id, checkNotNull(current.activeMonotonicMs))
            assertEquals(ExecutionState.active, repository.read(account, id)?.state)
            repository.pauseFromNotification(account, id, checkNotNull(current.activeMonotonicMs))
            assertEquals(ExecutionState.paused, repository.read(account, id)?.state)
        }
    }

    @Test
    fun aerobicCorrectionsRetainOriginalCueAndRemainScopedToTheOwner() = runBlocking {
        val name = UUID.randomUUID().toString()
        val original = apiJson.parseToJsonElement(
            """{"componentKey":"warmup","sectionId":"section-1","cueSeconds":120,"bout":2,"watts":165,"rpm":76}"""
        ).jsonObject
        try {
            val id = database(name).useDatabase { db ->
                db.workouts().replaceDay(day, listOf(row()))
                val repository = ExecutionRepository(db) { ExecutionTime(100_000, 50_000, 1) }
                val execution = repository.open(account, "session", day.date)
                repository.transition(account, execution.id, ExecutionState.active)
                repository.record(account, execution.id, "cue:120", 100_000, "aerobic_sample", original)
                assertEquals(1, repository.observedMeasurements(account, execution.id).first().size)
                execution.id
            }
            database(name).useDatabase { db ->
                val repository = ExecutionRepository(db) { ExecutionTime(103_000, 53_000, 1) }
                val correction = JsonObject(original + ("watts" to JsonPrimitive(172)))
                assertTrue(runCatching {
                    repository.correctMeasurement(account.copy(ownerId = "other"), id, "cue:120", correction)
                }.isFailure)
                assertTrue(runCatching {
                    repository.correctMeasurement(account, id, "cue:120",
                        JsonObject(correction + ("cueSeconds" to JsonPrimitive(240))))
                }.isFailure)
                assertTrue(runCatching {
                    repository.correctMeasurement(account, id, "cue:120",
                        JsonObject(original + ("watts" to JsonPrimitive(-1))))
                }.isFailure)
                repository.correctMeasurement(account, id, "cue:120", correction)
                val updated = repository.pending(account, id).single()
                assertEquals(correction, updated.payload)
                assertEquals("cue:120", updated.id)
                assertTrue(updated.pending)
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    private fun database(name: String) = Room.databaseBuilder(context, ScheduleDatabase::class.java, name)
        .addMigrations(
            SCHEDULE_MIGRATION_1_2, SCHEDULE_MIGRATION_2_3, SCHEDULE_MIGRATION_3_4,
            SCHEDULE_MIGRATION_4_5, SCHEDULE_MIGRATION_5_6, SCHEDULE_MIGRATION_6_7,
            SCHEDULE_MIGRATION_7_8, SCHEDULE_MIGRATION_8_9, SCHEDULE_MIGRATION_9_10,
            SCHEDULE_MIGRATION_10_11,
        ).build()

    private fun row(sessionId: String = "session") = CachedWorkout(
        day.origin, day.ownerId, day.date, sessionId, 0, "Original", "planned", 45, null, "", "",
        snapshot("Original"), "rev-1",
    )

    private fun snapshot(title: String) = """{
        "title":"$title","sessionType":"climbing","description":"","notes":"",
        "plannedDurationMin":45,"plannedIntensity":null,"futureField":true,
        "components":[{
            "key":"warmup","name":"Warm up","instructions":"","durationMin":null,
            "samplingProtocol":{"kind":"walking","intervalMinutes":5}
        }]
    }"""
}

internal inline fun <T> ScheduleDatabase.useDatabase(block: (ScheduleDatabase) -> T): T =
    try {
        block(this)
    } finally {
        close()
    }
