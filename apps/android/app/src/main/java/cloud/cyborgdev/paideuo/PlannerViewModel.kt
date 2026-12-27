package cloud.cyborgdev.paideuo

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import java.io.IOException
import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject
import retrofit2.HttpException

sealed interface SessionState {
    data object Checking : SessionState
    data class SignedOut(val message: String? = null, val busy: Boolean = false) : SessionState
    data object Unavailable : SessionState
    data class SignedIn(val ownerId: String, val navigationId: String) : SessionState
}

data class ScheduleState(
    val date: LocalDate = LocalDate.now(),
    val workouts: List<CachedWorkout> = emptyList(),
    val loading: Boolean = false,
    val error: Boolean = false,
    val offline: Boolean = false,
    val nativeContext: V2TrainingContext? = null,
    val upcoming: List<ScheduleEntry> = emptyList(),
    val revisionConflicts: List<V2CacheConflict> = emptyList(),
    // Transient, account/date-scoped display only, never inserted into the
    // execution cache. Cleared after the selected day's verified download.
    val preview: ScheduleDayPreview? = null,
    val recoveryLoading: Boolean = false,
    val recoveryDay: RecoveryDayState = RecoveryDayState(),
) {
    internal val unavailable: Boolean get() = error || offline
    internal val notice: String? get() = when {
        offline && workouts.isNotEmpty() -> "Offline mode · Showing saved schedule."
        offline -> "Offline mode · No saved workouts for this date. Connect to refresh your schedule."
        error && workouts.isNotEmpty() -> "Showing saved schedule. Refresh failed."
        error -> "Could not load the schedule."
        else -> null
    }
    internal val nativeRest: V2RestDay?
        get() = if (nativeContext != null) nativeContext.takeIf { it.date == date.toString() }?.restDays?.singleOrNull { it.date == date.toString() }
            else recoveryDay.rest?.takeIf { it.date == date.toString() }
    internal val isPrescribedRestDay: Boolean
        get() = preview?.cards?.let { (it.isNotEmpty() || nativeRest != null) && it.all { card -> card.status == "rest" } }
            ?: ((workouts.isNotEmpty() || nativeRest != null) && workouts.all { it.status == "rest" })
}

data class ExecutionActionState(
    val sessionId: String? = null,
    val busy: Boolean = false,
    val error: String? = null,
)

internal class PlannerViewModel(
    private val origin: String,
    private val api: PaideuoApi,
    private val tokens: TokenStore,
    private val repository: ScheduleRepository,
    private val executions: ExecutionRepository,
    private val onWorkoutAccountChanged: (ExecutionAccount?) -> Unit,
    savedStateHandle: SavedStateHandle,
    nutrition: NutritionRepository,
    journal: LogWriteJournal,
    private val isOffline: () -> Boolean = { false },
    private val publishedDatabase: ScheduleDatabase? = null,
) : ViewModel() {
    private val mutableSession = MutableStateFlow<SessionState>(SessionState.Checking)
    val session = mutableSession.asStateFlow()
    private val mutableSchedule = MutableStateFlow(ScheduleState())
    val schedule = mutableSchedule.asStateFlow()
    private var active: SavedSession? = null
    val meals = MealsController(origin, nutrition, viewModelScope, { active }) {
        endSession("Your session expired. Sign in again. Pending meal saves are kept.")
    }
    val trainingLog = TrainingLog(api, { active }, journal) {
        endSession("Your session expired. Sign in again.")
    }
    private val trainState = TrainSavedState(savedStateHandle)
    private val workoutSync = WorkoutSync(api, executions)
    private val mutableExecutionAction = MutableStateFlow(ExecutionActionState())
    val executionAction = mutableExecutionAction.asStateFlow()
    private data class DraftKey(val executionId: String, val position: Int, val ordinal: Int)

    private var executionJob: Job? = null
    private var draftJob: Job? = null
    private val pendingDrafts = linkedMapOf<DraftKey, StrengthSetDraft>()
    private var authJob: Job? = null
    private var scheduleJob: Job? = null
    private var recoveryJob: Job? = null
    private val recoveryRepository = publishedDatabase?.let { RecoveryRepository(it, api) }
    private val mutableRecoveryAction = MutableStateFlow(ExecutionActionState())
    val recoveryAction = mutableRecoveryAction.asStateFlow()

    internal fun recoveryNow() = executions.now()

    private suspend fun readRecovery(day: ScheduleDay): RecoveryDayState = try {
        recoveryRepository?.day(day) ?: RecoveryDayState()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        RecoveryDayState()
    }

    private suspend fun showRecovery(auth: SavedSession) {
        val date = mutableSchedule.value.date
        val cached = readRecovery(ScheduleDay(origin, checkNotNull(auth.ownerId), date.toString()))
        if (active == auth && mutableSchedule.value.date == date)
            mutableSchedule.value = mutableSchedule.value.copy(recoveryDay = cached)
    }

    private fun recoveryAction(key: String, run: suspend (RecoveryRepository, ExecutionAccount, SavedSession) -> Unit) {
        val auth = active ?: return
        val repo = recoveryRepository ?: return
        if (recoveryJob?.isActive == true) return
        mutableRecoveryAction.value = ExecutionActionState(key, busy = true)
        recoveryJob = viewModelScope.launch {
            try {
                run(repo, ExecutionAccount(origin, checkNotNull(auth.ownerId)), auth)
                if (active == auth) mutableRecoveryAction.value = ExecutionActionState()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                if (active == auth) {
                    if (failure is HttpException && failure.isExpiredSession()) {
                        endSession("Your session expired. Saved recovery evidence is kept on this device.")
                    } else mutableRecoveryAction.value = ExecutionActionState(key,
                        error = "Could not complete the recovery action. Review the saved state and retry.")
                }
            } finally {
                if (active == auth) showRecovery(auth)
            }
        }
    }

    internal fun editRecovery(key: String, change: (RecoveryDraft) -> RecoveryDraft) =
        recoveryAction(key) { repo, account, _ -> repo.edit(account, key, change) }

    internal fun saveRecovery(key: String) = recoveryAction(key) { repo, account, auth ->
        repo.stage(account, key)
        if (!isOffline()) repo.retry(account, auth.token, key)
    }

    internal fun discardRecovery(key: String) = recoveryAction(key) { repo, account, _ ->
        repo.discard(account, key)
    }

    private fun retryPendingRecovery() {
        if (isOffline()) return
        recoveryAction("pending-recovery") { repo, account, auth ->
            for (key in repo.pending(account)) {
                if (active != auth || isOffline()) break
                try {
                    repo.retry(account, auth.token, key)
                } catch (failure: HttpException) {
                    if (failure.code() !in listOf(400, 404, 409, 413, 422)) throw failure
                    // Rejected entries remain visible for explicit reconciliation.
                }
            }
        }
    }

    init {
        restore()
    }

    fun restore() {
        if (authJob?.isActive == true) return
        mutableSession.value = SessionState.Checking
        authJob = viewModelScope.launch {
            try {
                val saved = tokens.read()
                if (saved == null) {
                    trainState.clear()
                    mutableSession.value = SessionState.SignedOut()
                } else {
                    try {
                        activate(api.refresh(saved.token), restoreTrain = true)
                    } catch (error: IOException) {
                        if (saved.ownerId == null) throw error
                        activateLocal(saved, restoreTrain = true)
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (error is HttpException && error.code() in listOf(401, 403, 404)) {
                    trainState.clear()
                    tokens.clear()
                    mutableSession.value = SessionState.SignedOut("Your session expired. Sign in again.")
                } else {
                    mutableSession.value = SessionState.Unavailable
                }
            }
        }
    }

    fun signIn(identity: String, password: String) {
        if (authJob?.isActive == true || mutableSession.value !is SessionState.SignedOut) return
        mutableSession.value = SessionState.SignedOut(busy = true)
        authJob = viewModelScope.launch {
            try {
                activate(api.signIn(PasswordCredentials(identity.trim(), password)))
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                val message = if (error is HttpException && error.code() in listOf(400, 401, 403)) {
                    "Check your email and password."
                } else {
                    "Could not sign in. Try again."
                }
                mutableSession.value = SessionState.SignedOut(message)
            }
        }
    }

    private suspend fun activate(auth: AuthResponse, restoreTrain: Boolean = false) {
        val saved = SavedSession(auth.token, auth.record.id)
        tokens.save(saved)
        activateLocal(saved, restoreTrain)
    }

    private fun activateLocal(saved: SavedSession, restoreTrain: Boolean) {
        active = saved
        val account = ExecutionAccount(origin, checkNotNull(saved.ownerId))
        val train = trainState.start(account, restoreTrain)
        onWorkoutAccountChanged(account)
        load(train.date)
        if (active == saved) {
            mutableSession.value = SessionState.SignedIn(account.ownerId, train.navigationId)
            retryPendingV2()
            retryPendingRecovery()
        }
    }

    suspend fun publishedPrograms(ownerId: String): V2PublishedProgramIndex {
        val auth = checkNotNull(active?.takeIf { it.ownerId == ownerId })
        val result = api.v2PublishedPrograms(auth.token)
        check(active == auth)
        return result.requireOwner(ownerId)
    }

    suspend fun publishedPlan(ownerId: String, programId: String): V2PublishedReview {
        val auth = checkNotNull(active?.takeIf { it.ownerId == ownerId })
        val envelope = api.v2PublishedExecutions(auth.token, programId)
        val attempts = checkNotNull(publishedDatabase).v2Offline().attempts(origin, ownerId, programId)
        val access = try {
            api.v2RuntimeAccess(auth.token, programId).also {
                require(it.programId == programId && it.completedExecutionIds.distinct().size == it.completedExecutionIds.size)
                require(it.completedExecutionIds.all { id -> envelope.items.any { item -> item.executionId == id } })
            }
        } catch (error: HttpException) {
            if (error.code() != 404) throw error
            null // Server predates runtime activation.
        }
        check(active == auth)
        return inspectV2PublishedPlan(programId, envelope, attempts).copy(runtime = access)
    }

    suspend fun startV2(ownerId: String, programId: String, executionId: String, expectedDate: String? = null, expectedSeal: String? = null): WorkoutExecution {
        val auth = checkNotNull(active?.takeIf { it.ownerId == ownerId })
        val account = ExecutionAccount(origin, ownerId)
        val offline = isOffline()
        val binding = if (offline) {
            val date = checkNotNull(expectedDate) { "Open the downloaded workout from your schedule." }
            repository.cached(ScheduleDay(origin, ownerId, date))
                .single { it.sessionId == v2RuntimeSessionId(executionId) }.downloadedV2Binding()
                .also {
                    check(it.published.programId == programId &&
                        (expectedSeal == null || it.seal.snapshotHash == expectedSeal))
                }
        } else {
            val access = api.v2RuntimeAccess(auth.token, programId)
            val envelope = api.v2PublishedExecutions(auth.token, programId)
            authorizedV2Binding(access, envelope, programId, executionId, expectedDate, expectedSeal)
        }
        check(active == auth)
        return repository.startV2WithAuthority(account, auth.token.takeUnless { offline }, binding) {
            check(active == auth)
            val execution = executions.openV2(account, binding)
            if (execution.state == ExecutionState.ready)
                executions.transition(account, execution.id, ExecutionState.active, selectForExecution = true)
            else execution
        }
    }

    fun unfinished(ownerId: String) = executions.unfinished(ExecutionAccount(origin, ownerId))

    fun execution(ownerId: String, sessionId: String) =
        executions.session(ExecutionAccount(origin, ownerId), sessionId)

    fun executionsForDay(ownerId: String, date: LocalDate) =
        executions.day(ExecutionAccount(origin, ownerId), date.toString())

    fun cachedWorkout(ownerId: String, date: String, sessionId: String) =
        repository.observe(ScheduleDay(origin, ownerId, date), sessionId)

    fun executionTime() = executions.now()

    fun openSection(ownerId: String, id: String) = executions.openSection(ExecutionAccount(origin, ownerId), id)

    internal fun observedSections(ownerId: String, id: String) =
        executions.observedSections(ExecutionAccount(origin, ownerId), id)

    fun observedMeasurements(ownerId: String, id: String) =
        executions.observedMeasurements(ExecutionAccount(origin, ownerId), id)

    fun measurementIds(ownerId: String, id: String) =
        executions.measurementIds(ExecutionAccount(origin, ownerId), id)

    fun changeExecution(sessionId: String, executionId: String?, state: ExecutionState, date: String) {
        executeWorkoutAction(sessionId) { account ->
            if (executionId == null && sessionId.startsWith("v2-runtime:")) {
                check(state == ExecutionState.active)
                val workout = repository.cached(ScheduleDay(origin, account.ownerId, date))
                    .single { it.sessionId == sessionId && it.status == "planned" }
                val revision = checkNotNull(workout.revision).split(":")
                check(revision.size == 3 && revision[0] == "v2-runtime")
                startV2(account.ownerId, revision[1], sessionId.removePrefix("v2-runtime:"), date, revision[2])
                return@executeWorkoutAction
            }
            val id = executionId ?: executions.open(account, sessionId, date).id
            executions.transition(account, id, state, selectForExecution = true)
        }
    }

    fun resetExecution(execution: WorkoutExecution) =
        executeWorkoutAction(execution.sessionId) { account ->
            executions.reset(account, execution.id)
        }

    fun expireIfStale(execution: WorkoutExecution) {
        val ownerId = active?.ownerId ?: return
        if (execution.ownerId != ownerId) return
        viewModelScope.launch {
            runCatching { executions.expireIfStale(ExecutionAccount(origin, ownerId), execution.id) }
        }
    }

    internal fun selectComponent(execution: WorkoutExecution, position: Int) =
        executeWorkoutAction(execution.sessionId) { executions.selectComponent(it, execution.id, position) }

    internal fun startComponent(execution: WorkoutExecution, position: Int) =
        executeWorkoutAction(execution.sessionId) { executions.startComponent(it, execution.id, position) }

    internal fun saveSetDraft(execution: WorkoutExecution, position: Int, draft: StrengthSetDraft) {
        val ownerId = active?.ownerId ?: return
        if (execution.ownerId != ownerId) return
        pendingDrafts[DraftKey(execution.id, position, draft.ordinal)] = draft
        if (draftJob?.isActive == true || executionJob?.isActive == true) return
        draftJob = viewModelScope.launch {
            try {
                flushSetDrafts(ExecutionAccount(origin, ownerId))
                if (mutableExecutionAction.value.error == draftError) {
                    mutableExecutionAction.value = ExecutionActionState()
                }
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                mutableExecutionAction.value = ExecutionActionState(execution.sessionId, error = draftError)
            }
        }
    }

    private suspend fun flushSetDrafts(account: ExecutionAccount) {
        while (pendingDrafts.isNotEmpty()) {
            val (key, value) = pendingDrafts.entries.first().toPair()
            executions.saveSetDraft(account, key.executionId, key.position, value)
            if (pendingDrafts[key] == value) pendingDrafts.remove(key)
        }
    }

    internal fun editSet(
        execution: WorkoutExecution, position: Int, ordinal: Int, set: StrengthSet, onSaved: () -> Unit,
    ) = executeWorkoutAction(execution.sessionId) {
        executions.editSet(it, execution.id, position, ordinal, set)
        onSaved()
    }

    internal fun recordSet(execution: WorkoutExecution, position: Int, ordinal: Int, set: StrengthSet, eventId: String) =
        executeWorkoutAction(execution.sessionId) { executions.recordSet(it, execution.id, position, ordinal, set, eventId) }

    internal fun deleteSet(execution: WorkoutExecution, position: Int, setId: String, done: () -> Unit) =
        executeWorkoutAction(execution.sessionId) {
            executions.deleteSet(it, execution.id, position, setId)
            done()
        }

    internal fun stopComponent(execution: WorkoutExecution, position: Int) =
        executeWorkoutAction(execution.sessionId) { executions.stopComponent(it, execution.id, position) }

    internal fun updateComponent(
        execution: WorkoutExecution, position: Int, value: ComponentProgress, done: () -> Unit,
    ) = executeWorkoutAction(execution.sessionId) {
        executions.updateComponent(it, execution.id, position, value.durationMin, value.rounds, value.notes, value.rpe)
        done()
    }

    internal fun saveBenchmark(
        execution: WorkoutExecution, position: Int, result: BenchmarkResult, done: () -> Unit,
    ) = executeWorkoutAction(execution.sessionId) {
        executions.saveBenchmark(it, execution.id, position, result)
        done()
    }

    internal fun endRest(execution: WorkoutExecution) =
        executeWorkoutAction(execution.sessionId) { executions.endRest(it, execution.id) }

    internal fun completeComponent(execution: WorkoutExecution, position: Int) =
        executeWorkoutAction(execution.sessionId) { executions.completeComponent(it, execution.id, position) }

    internal fun beginReview(execution: WorkoutExecution) =
        executeWorkoutAction(execution.sessionId) { executions.beginReview(it, execution.id) }

    internal fun leaveReview(execution: WorkoutExecution) =
        executeWorkoutAction(execution.sessionId) { executions.leaveReview(it, execution.id) }

    internal suspend fun reviewData(execution: WorkoutExecution) =
        executions.reviewData(ExecutionAccount(execution.origin, execution.ownerId), execution.id)

    internal fun saveReview(execution: WorkoutExecution, edits: WorkoutReviewEdits) =
        executeWorkoutAction(execution.sessionId) { account ->
            if (execution.isV2Runtime) {
                executions.saveV2Review(account, execution.id, edits)
                // A successful local completion is not an offline error. The
                // immutable pending attempt will be submitted on reconnection.
                if (isOffline()) return@executeWorkoutAction
            } else executions.saveReview(account, execution.id, edits)
            syncSavedWorkout(account, execution.id)
        }

    // Only durable production workout attempts are retried. Rehearsal journals
    // have no corresponding runtime execution and must never be submitted here.
    internal fun retryPendingV2() {
        val auth = active ?: return
        val owner = auth.ownerId ?: return
        val db = publishedDatabase ?: return
        if (isOffline() || executionJob?.isActive == true) return
        val account = ExecutionAccount(origin, owner)
        executionJob = viewModelScope.launch {
            for (attempt in db.v2Offline().accountAttempts(origin, owner).filter { it.state == "pending" }) {
                if (active != auth || isOffline()) break
                val execution = executions.read(account, attempt.attemptId)
                    ?.takeIf { it.isV2Runtime && it.state == ExecutionState.finished } ?: continue
                mutableExecutionAction.value = ExecutionActionState(execution.sessionId, busy = true)
                try {
                    syncSavedWorkout(account, execution.id)
                    mutableExecutionAction.value = ExecutionActionState()
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    if (error is HttpException && error.isExpiredSession()) {
                        endSession("Your session expired. Sign in again. Saved workouts are kept on this device.")
                        break
                    }
                    mutableExecutionAction.value = ExecutionActionState(execution.sessionId,
                        error = "Your workout is saved. Retry sync when connected.")
                    // Avoid repeated submissions while the server or network is unavailable.
                    break
                }
            }
        }
    }

    internal fun releaseV2Download(workout: CachedWorkout) =
        executeWorkoutAction(workout.sessionId) { account ->
            if (isOffline()) error("Connect to release this downloaded workout.")
            val binding = workout.downloadedV2Binding()
            val auth = checkNotNull(active)
            repository.releaseV2Download(
                account, auth.token, binding.published.programId, binding.published.executionId, binding,
            )
            load(LocalDate.parse(workout.date))
        }

    internal fun syncWorkout(execution: WorkoutExecution) =
        executeWorkoutAction(execution.sessionId) {
            if (execution.isV2Runtime && isOffline()) return@executeWorkoutAction
            syncSavedWorkout(it, execution.id)
        }

    internal fun onConnectivityChanged() {
        if (active == null) return
        if (mutableSchedule.value.offline != isOffline()) load()
        retryPendingV2()
        retryPendingRecovery()
    }

    private suspend fun syncSavedWorkout(account: ExecutionAccount, id: String) {
        val auth = checkNotNull(active)
        val execution = checkNotNull(executions.read(account, id))
        val date = if (execution.isV2Runtime) {
            try {
                V2RuntimeSync(api, executions).submit(account, id, auth.token)
            } catch (_: IOException) {
                error("Offline. Your workout is saved on this device. Retry sync when connected.")
            } catch (_: SerializationException) {
                error("Could not read the receipt. Your workout is saved. Retry sync.")
            } catch (failure: HttpException) {
                if (failure.isExpiredSession()) throw failure
                error("Workout completion was not accepted. Your original workout is saved. Retry sync or review the server.")
            }
            LocalDate.parse(execution.scheduledDate)
        } else workoutSync.submit(account, id, auth.token) ?: return
        if (mutableSchedule.value.date == date) {
            load(date)
        } else {
            try {
                repository.refresh(ScheduleDay(origin, account.ownerId, date.toString()), auth.token)
            } catch (error: CancellationException) {
                throw error
            } catch (error: HttpException) {
                if (error.isExpiredSession()) throw error
            } catch (_: IOException) {
                // The completion has already been acknowledged.
            } catch (_: SerializationException) {
                // A later schedule refresh can still update the cache.
            }
        }
    }

    internal fun acceptSyncConflict(execution: WorkoutExecution) =
        executeWorkoutAction(execution.sessionId) { executions.acceptSyncConflict(it, execution.id) }

    fun correctMeasurement(execution: WorkoutExecution, eventId: String, payload: JsonObject, done: () -> Unit) =
        executeWorkoutAction(execution.sessionId) { account ->
            executions.correctMeasurement(account, execution.id, eventId, payload)
            done()
        }

    fun saveMeasurement(execution: WorkoutExecution, eventId: String, payload: JsonObject) =
        executeWorkoutAction(execution.sessionId) { account ->
            executions.record(account, execution.id, eventId, executions.now().wallMs, "aerobic_sample", payload)
        }

    private fun executeWorkoutAction(sessionId: String, action: suspend (ExecutionAccount) -> Unit) {
        val ownerId = active?.ownerId ?: return
        if (executionJob?.isActive == true) return
        mutableExecutionAction.value = ExecutionActionState(sessionId, busy = true)
        executionJob = viewModelScope.launch {
            try {
                draftJob?.join()
                val account = ExecutionAccount(origin, ownerId)
                flushSetDrafts(account)
                action(account)
                mutableExecutionAction.value = ExecutionActionState()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (error is HttpException && error.isExpiredSession()) {
                    endSession("Your session expired. Sign in again. Saved workouts are kept on this device.")
                    return@launch
                }
                val message = if (error is IllegalStateException) error.message else null
                mutableExecutionAction.value = ExecutionActionState(
                    sessionId, error = message ?: "Could not save the workout. Try again.",
                )
            }
        }
    }

    fun load(date: LocalDate = mutableSchedule.value.date) {
        val auth = active ?: return
        trainState.selectDate(date)
        val previous = scheduleJob
        previous?.cancel()
        mutableSchedule.value = ScheduleState(
            date, mutableSchedule.value.workouts.takeIf { mutableSchedule.value.date == date }.orEmpty(),
            loading = true,
        )
        scheduleJob = viewModelScope.launch {
            previous?.join()
            val day = ScheduleDay(origin, checkNotNull(auth.ownerId), date.toString())
            try {
                if (isOffline()) {
                    val cached = repository.cached(day)
                    val upcoming = repository.upcoming(day, null)
                    val recovery = readRecovery(day)
                    if (active == auth && mutableSchedule.value.date == date)
                        mutableSchedule.value = ScheduleState(date, cached, offline = true, upcoming = upcoming, recoveryDay = recovery)
                } else {
                    val overview = repository.overview(day, auth.token)
                    if (active != auth || mutableSchedule.value.date != date) return@launch
                    // Render the selected date and upcoming days immediately; the
                    // full prescription/authority download is independent of list display.
                    mutableSchedule.value = ScheduleState(
                        date, loading = true, nativeContext = overview.context(day.date),
                        upcoming = overview.upcoming(day.date), preview = ScheduleDayPreview(day, overview.day(day.date)),
                    )
                    val workouts = repository.refresh(day, auth.token, overview)
                    if (active != auth || mutableSchedule.value.date != date) return@launch
                    // If a revision landed between the compact read and the full
                    // download, don't associate stale cycle context with it.
                    val context = overview.context(day.date).takeIf { overview.matchesDay(day.date, workouts) }
                    val rest = context?.restDays?.singleOrNull { it.date == day.date }
                    mutableSchedule.value = ScheduleState(
                        date, workouts, nativeContext = context,
                        upcoming = overview.upcoming(day.date), revisionConflicts = repository.revisionConflicts(),
                        recoveryLoading = true,
                    )
                    try {
                        recoveryRepository?.refresh(day, auth.token, rest,
                            if (context != null) overview.recoveryAssignments(day.date) else emptyList())
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (failure: Exception) {
                        if (failure is HttpException && failure.isExpiredSession()) throw failure
                        // Known assignments remain visible even if the evidence endpoint fails.
                    }
                    val recovery = readRecovery(day)
                    if (active == auth && mutableSchedule.value.date == date)
                        mutableSchedule.value = mutableSchedule.value.copy(recoveryDay = recovery, recoveryLoading = false)

                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (error is HttpException && error.isExpiredSession()) {
                    endSession("Your session expired. Sign in again.")
                } else {
                    var cacheFailed = false
                    val cached = try {
                        repository.cached(day)
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        cacheFailed = true
                        emptyList()
                    }
                    val offline = !cacheFailed && error is IOException && isOffline()
                    val upcoming = try {
                        repository.upcoming(day, null)
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        emptyList()
                    }
                    val recovery = readRecovery(day)
                    if (active == auth && mutableSchedule.value.date == date)
                        mutableSchedule.value = ScheduleState(date, cached, error = !offline, offline = offline, upcoming = upcoming, recoveryDay = recovery)
                }
            }
        }
    }

    fun signOut() = endSession()

    private fun endSession(message: String? = null) {
        val ownerId = active?.ownerId ?: return
        active = null
        meals.reset()
        trainingLog.clearDisplayReads()
        trainState.clear()
        onWorkoutAccountChanged(null)
        mutableSession.value = SessionState.Checking
        mutableSchedule.value = ScheduleState()
        val previous = scheduleJob
        val execution = executionJob
        val drafts = draftJob
        val recovery = recoveryJob
        mutableRecoveryAction.value = ExecutionActionState()
        mutableExecutionAction.value = ExecutionActionState()
        authJob = viewModelScope.launch {
            previous?.cancelAndJoin()
            execution?.cancelAndJoin()
            drafts?.cancelAndJoin()
            recovery?.cancelAndJoin()
            pendingDrafts.clear()
            mutableExecutionAction.value = ExecutionActionState()
            tokens.clear()
            val notice = try {
                repository.clearAccount(origin, ownerId)
                message
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                "Signed out. The saved schedule could not be cleared."
            }
            mutableSession.value = SessionState.SignedOut(notice)
        }
    }
}

private const val draftError = "Could not save the set draft. Try again."



