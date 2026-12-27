package cloud.cyborgdev.paideuo

import java.time.LocalDate
import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ScheduleStateTest {
    private val rest = CachedWorkout(
        origin = "https://paideuo.example", ownerId = "owner", date = "2026-12-09",
        sessionId = "rest", position = 0, title = "Recovery", status = "rest",
        durationMin = null, durationMax = null, description = "", notes = "",
    )

    @Test
    fun recoveryAssignmentDistinguishesUnknownEmptyAndExactSnapshot() {
        val key = "a".repeat(64)
        val hash = "b".repeat(64)
        val assigned = RecoveryAssignment("assigned", key, hash, "Mobility")
        val unassigned = RecoveryAssignment("unassigned")
        assertTrue(assigned.valid())
        assertTrue(unassigned.valid())
        assertFalse(assigned.copy(snapshotHash = null).valid())
        assertFalse(unassigned.copy(title = "Mobility").valid())
        val snapshot = RecoverySnapshot(1, key, hash, rest.date, "Mobility", "Gentle movement",
            listOf(RecoveryActivity("component", "Stretch")), emptyList())
        assertTrue(snapshot.matches(assigned, rest.date))
        assertFalse(snapshot.matches(assigned, "2026-12-10"))
        assertFalse(snapshot.matches(assigned.copy(snapshotHash = "c".repeat(64)), rest.date))
        assertFalse(snapshot.matches(unassigned, rest.date))
        assertFalse(snapshot.copy(activities = snapshot.activities + snapshot.activities).matches(assigned, rest.date))
        val legacy = apiJson.decodeFromString<V2RestDay>(
            """{"date":"2026-12-09","day":1,"dayCount":3,"cycleName":"Capacity"}""")
        assertNull(legacy.recovery)
    }

    @Test
    fun usesCachedRestStatusEvenWithoutPrescriptionDetails() {
        assertTrue(ScheduleState(workouts = listOf(rest), error = true).isPrescribedRestDay)
    }

    @Test
    fun blankAndMixedDaysKeepTheSchedule() {
        val workout = rest.copy(sessionId = "workout", title = "Rest Day", status = "planned")
        assertFalse(ScheduleState().isPrescribedRestDay)
        assertFalse(ScheduleState(workouts = listOf(rest, workout)).isPrescribedRestDay)
    }
    @Test
    fun workoutSummariesSeparatePlannedHistoryAndPrescribedRecovery() {
        val planned = (1..6).map { rest.copy(sessionId = "planned-$it", status = "planned", position = it) }
        val history = listOf(
            rest.copy(sessionId = "completed", status = "completed"),
            rest.copy(sessionId = "skipped", status = "skipped"),
        )
        val date = LocalDate.parse(rest.date)
        val state = ScheduleState(date = date, workouts = planned + history + rest)
        val featured = state.todaySummary(null, emptyList())
        assertEquals(planned.first().sessionId, featured.featured?.id)
        assertEquals(planned.drop(1).map { it.sessionId }, featured.upcoming.map { it.id })
        assertEquals(history.map { it.sessionId }, featured.history.map { it.id })
        assertEquals(listOf(rest.sessionId), featured.recovery.map { it.id })
        assertFalse(featured.restOnly)

        val execution = openWorkout(planned[1].sessionId, date)
        val running = state.todaySummary(execution, listOf(execution))
        assertEquals(execution, running.openWorkout)
        assertNull(running.featured)
        assertEquals(planned.filterNot { it.sessionId == execution.sessionId }.map { it.sessionId },
            running.upcoming.map { it.id })
    }

    @Test
    fun compactPreviewRendersBeforeDownloadButCannotStartAnExecution() {
        val date = LocalDate.parse(rest.date)
        val day = ScheduleDay(rest.origin, rest.ownerId, rest.date)
        val card = ScheduleOverviewCard("v2-runtime:one", "v2-runtime:program:seal", rest.date, "program",
            "planned", "Strength", "strength", 40, 50, "cycle", emptyList(), trainingPeriod = "am", optional = false)
        val completed = card.copy(id = "completed", status = "completed", trainingPeriod = "pm", optional = true)
        val state = ScheduleState(date = date, loading = true, preview = ScheduleDayPreview(day, listOf(card, completed)))
        val summary = state.todaySummary(null, emptyList())
        assertEquals(card.id, summary.featured?.id)
        assertEquals(listOf(completed.id), summary.history.map { it.id })
        assertTrue(state.workouts.isEmpty())
        val plan = state.dayTrainingPlan(null, emptyList())
        assertTrue(plan.sessions.none { it.canStart(false) })
        assertEquals(listOf(TrainingPeriod.Morning, TrainingPeriod.Evening), plan.groups.map { it.period })
        assertEquals(1, plan.optional.size)
        assertTrue(plan.optional.single().done)
        assertFalse(state.isPrescribedRestDay)
        assertTrue(state.copy(preview = ScheduleDayPreview(day, listOf(card.copy(status = "rest")))).isPrescribedRestDay)
    }

    @Test
    fun retrospectiveOneOffResultsBelongToSelectedDayNotUpcomingDays() {
        val date = LocalDate.parse(rest.date)
        val completed = rest.copy(sessionId = "one-off", title = "Free climbing", status = "completed")
        val evening = rest.copy(sessionId = "evening", status = "planned")
        val sameDay = ScheduleEntry("evening", rest.date, "Evening", "mobility", "10 min", "Planned")
        val tomorrow = sameDay.copy(id = "tomorrow", date = date.plusDays(1).toString())
        val yesterday = sameDay.copy(id = "yesterday", date = date.minusDays(1).toString())
        val restDate = date.plusDays(2).toString()
        val context = V2TrainingContext(rest.date, true, emptyList(), listOf(
            V2RestDay(rest.date, 1, 3, "Capacity"),
            V2RestDay(tomorrow.date, 2, 3, "Capacity"),
            V2RestDay(restDate, 3, 3, "Capacity"),
        ))
        val state = ScheduleState(date = date, workouts = listOf(completed, evening),
            nativeContext = context, upcoming = listOf(tomorrow, yesterday, sameDay, tomorrow))
        val summary = state.todaySummary(null, emptyList())
        assertEquals(listOf(completed.sessionId), summary.history.map { it.id })
        assertEquals(evening.sessionId, summary.featured?.id)
        assertTrue(summary.upcoming.isEmpty())
        assertEquals(listOf(tomorrow, ScheduleEntry(NATIVE_REST_MENU, restDate, "Rest day", "mobility", null, "Rest")),
            state.laterScheduleEntries())

        val completedOnly = state.copy(workouts = listOf(completed))
        val completedSummary = completedOnly.todaySummary(null, emptyList())
        assertNull(completedSummary.featured)
        assertEquals(listOf(completed.sessionId), completedSummary.history.map { it.id })
        assertNull(nativeTodayState(completedOnly, completedSummary, emptyList(), true))
    }

    @Test
    fun restOnlyDayKeepsAnOffDatePausedWorkoutAvailable() {
        val date = LocalDate.parse(rest.date)
        val paused = openWorkout("earlier", date.minusDays(2)).copy(state = ExecutionState.paused)
        val state = ScheduleState(date = date, workouts = listOf(rest), error = true)
        val summary = state.todaySummary(paused, emptyList())
        assertTrue(summary.restOnly)
        assertEquals(paused, summary.openWorkout)
        assertTrue(summary.upcoming.isEmpty())

        assertFalse(state.copy(workouts = emptyList()).todaySummary(paused, emptyList()).restOnly)
        assertFalse(state.todaySummary(paused.copy(scheduledDate = rest.date), emptyList()).restOnly)
    }

    @Test
    fun changingDatesDoesNotResolveTheHeaderToAnEmptyScheduleWhileLoading() {
        val workout = rest.copy(sessionId = "workout", status = "planned")
        assertEquals("Training day", ScheduleState(workouts = listOf(workout)).todaySummary(null, emptyList()).dayLabel)
        assertNull(ScheduleState(loading = true).todaySummary(null, emptyList()).dayLabel)
        assertEquals("Rest day", ScheduleState(workouts = listOf(rest)).todaySummary(null, emptyList()).dayLabel)
        assertEquals("Training schedule", ScheduleState().todaySummary(null, emptyList()).dayLabel)
    }

    @Test
    fun offlineNoticeIsInformationalAndRetainsSavedWorkouts() {
        val state = ScheduleState(workouts = listOf(rest), offline = true)
        assertFalse(state.error)
        assertTrue(state.unavailable)
        assertEquals("Offline mode · Showing saved schedule.", state.notice)
        assertTrue(state.isPrescribedRestDay)
    }

    @Test
    fun offlineWithoutCacheDoesNotClaimAnEmptyLiveSchedule() {
        val state = ScheduleState(offline = true)
        assertTrue(state.unavailable)
        assertFalse(state.error)
        assertEquals("Offline mode · No saved workouts for this date. Connect to refresh your schedule.", state.notice)
    }

    @Test
    fun genuineRefreshFailuresAndSuccessfulLoadsRemainDistinct() {
        assertEquals("Showing saved schedule. Refresh failed.", ScheduleState(workouts = listOf(rest), error = true).notice)
        assertEquals("Could not load the schedule.", ScheduleState(error = true).notice)
        assertNull(ScheduleState().notice)
        assertFalse(ScheduleState().unavailable)
    }

    private val legacyId = "abcde12345abcde"
    private val migratedHistory = rest.copy(
        sessionId = "v2-history:$legacyId", revision = "v2-history:program",
        title = "Climbing", status = "completed",
    )

    private fun localCompleted(sessionId: String = legacyId) = WorkoutExecution(
        "local-$sessionId", rest.origin, rest.ownerId, sessionId, rest.date,
        """{"title":"Climbing","sessionType":"climbing","description":"","notes":"","plannedDurationMin":45,"plannedIntensity":null,"components":[]}""",
        "rev", state = ExecutionState.synced,
    )

    @Test
    fun migratedCompletedHistoryReplacesSyncedLegacyCardButKeepsCanonicalNavigation() {
        val state = ScheduleState(date = LocalDate.parse(rest.date), workouts = listOf(migratedHistory))
        for (offline in listOf(false, true)) {
            val summary = state.copy(offline = offline).todaySummary(null, listOf(localCompleted()))
            assertEquals(listOf(migratedHistory.sessionId), summary.history.map { it.id })
            assertEquals(listOf("Completed"), summary.history.map { it.status })
        }
    }

    @Test
    fun migratedHistoryNeverHidesPendingEditsOrStrengthSetFollowUp() {
        val state = ScheduleState(date = LocalDate.parse(rest.date), workouts = listOf(migratedHistory))
        val local = localCompleted()
        val attempts = listOf(
            local.copy(state = ExecutionState.finished),
            local.withProgress(WorkoutProgress(editsAfterSyncAttempt = true)),
            local.withProgress(WorkoutProgress(conflictRevision = "server-revision")),
            local.withProgress(WorkoutProgress(components = mapOf(
                0 to ComponentProgress(sets = listOf(StrengthSet(20.0, "kg", "5", null))),
            ))),
        )
        for (attempt in attempts) {
            assertEquals(listOf(migratedHistory.sessionId, legacyId),
                state.todaySummary(null, listOf(attempt)).history.map { it.id })
        }
    }

    @Test
    fun migratedHistoryDoesNotCollapseDifferentIdentityScopeOrNonCompletedRows() {
        val date = LocalDate.parse(rest.date)
        val unrelatedRows = listOf(
            migratedHistory.copy(sessionId = "v2-history:another", title = "Climbing"),
            migratedHistory.copy(ownerId = "another-owner"),
            migratedHistory.copy(origin = "https://another.example"),
            migratedHistory.copy(date = date.minusDays(1).toString()),
            migratedHistory.copy(status = "skipped"),
            migratedHistory.copy(revision = null),
            migratedHistory.copy(sessionId = "v2-runtime:$legacyId", revision = "v2-runtime:program:seal"),
        )
        for (row in unrelatedRows) {
            val summary = ScheduleState(date = date, workouts = listOf(row)).todaySummary(null, listOf(localCompleted()))
            assertEquals(listOf(row.sessionId, legacyId), summary.history.map { it.id })
        }
    }

    @Test
    fun localSyncedHistoryRemainsAvailableWithoutCanonicalCachedHistory() {
        val state = ScheduleState(date = LocalDate.parse(rest.date), offline = true)
        val summary = state.todaySummary(null, listOf(localCompleted()))
        assertEquals(listOf(legacyId), summary.history.map { it.id })
        assertEquals(listOf("Synced"), summary.history.map { it.status })
    }

    @Test
    fun ordinarySameIdSyncedWorkoutStillAppearsOnce() {
        val row = rest.copy(sessionId = legacyId, status = "completed")
        val summary = ScheduleState(date = LocalDate.parse(rest.date), workouts = listOf(row))
            .todaySummary(null, listOf(localCompleted()))
        assertEquals(listOf(legacyId), summary.history.map { it.id })
    }

    @Test
    fun nativeStateRequiresVerifiedActivationContextAndRetainsLegacyRest() {
        val date = LocalDate.parse(rest.date)
        val empty = ScheduleState(date = date)
        fun state(s: ScheduleState) = nativeTodayState(s, s.todaySummary(null, emptyList()), emptyList(), true)
        assertNull(state(empty))
        val unactivated = empty.copy(nativeContext = V2TrainingContext(rest.date, true, emptyList()))
        assertEquals(NativeTodayState.Unactivated, state(unactivated))
        assertNull(state(unactivated.copy(offline = true)))
        assertNull(state(unactivated.copy(workouts = listOf(rest))))
        val native = rest.copy(sessionId = "v2-runtime:native", status = "planned")
        assertEquals(NativeTodayState.Planned(native), state(empty.copy(workouts = listOf(native))))
    }

    @Test
    fun nativeResumePrecedesOtherWorkoutsOnlineAndOffline() {
        val date = LocalDate.parse(rest.date)
        val running = openWorkout("v2-runtime:execution", date)
        val schedule = ScheduleState(date = date, offline = true)
        assertEquals(NativeTodayState.InProgress(running),
            nativeTodayState(schedule, schedule.todaySummary(running, emptyList()), emptyList(), true))
        assertEquals(NativeTodayState.InProgress(running), nativeTodayState(schedule.copy(offline = false),
            schedule.todaySummary(running, emptyList()), emptyList(), true))
    }

    @Test
    fun publishedProtectedRestDoesNotRequireAnExecutableWorkout() {
        val date = LocalDate.parse(rest.date)
        val context = V2TrainingContext(rest.date, false, emptyList(), listOf(V2RestDay(rest.date, 3, 9, "Capacity")))
        val state = ScheduleState(date = date, nativeContext = context)
        assertTrue(state.isPrescribedRestDay)
        assertTrue(state.todaySummary(null, emptyList()).restOnly)
        assertFalse(state.copy(date = date.plusDays(1)).isPrescribedRestDay)
        assertFalse(state.copy(workouts = listOf(rest.copy(status = "planned"))).isPrescribedRestDay)
    }

    private fun openWorkout(sessionId: String, date: LocalDate) = WorkoutExecution(
        "local-$sessionId", rest.origin, rest.ownerId, sessionId, date.toString(), "{}", "rev",
        state = ExecutionState.active,
    )
}
