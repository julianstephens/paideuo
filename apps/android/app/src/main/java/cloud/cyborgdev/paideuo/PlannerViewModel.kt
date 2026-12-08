package cloud.cyborgdev.paideuo

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import java.io.IOException
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import retrofit2.HttpException

sealed interface SessionState {
    data object Checking : SessionState
    data class SignedOut(val message: String? = null, val busy: Boolean = false) : SessionState
    data object Unavailable : SessionState
    data class SignedIn(val ownerId: String) : SessionState
}

data class ScheduleState(
    val date: LocalDate = LocalDate.now(),
    val workouts: List<CachedWorkout> = emptyList(),
    val loading: Boolean = false,
    val error: Boolean = false,
)

data class ExecutionActionState(
    val sessionId: String? = null,
    val busy: Boolean = false,
    val error: String? = null,
)

class PlannerViewModel(
    private val origin: String,
    private val api: PaideuoApi,
    private val tokens: TokenStore,
    private val repository: ScheduleRepository,
    private val executions: ExecutionRepository,
) : ViewModel() {
    private val mutableSession = MutableStateFlow<SessionState>(SessionState.Checking)
    val session = mutableSession.asStateFlow()
    private val mutableSchedule = MutableStateFlow(ScheduleState())
    val schedule = mutableSchedule.asStateFlow()
    private var active: SavedSession? = null
    private val mutableExecutionAction = MutableStateFlow(ExecutionActionState())
    val executionAction = mutableExecutionAction.asStateFlow()
    private var executionJob: Job? = null
    private var authJob: Job? = null
    private var scheduleJob: Job? = null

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
                    mutableSession.value = SessionState.SignedOut()
                } else {
                    try {
                        activate(api.refresh(saved.token))
                    } catch (error: IOException) {
                        if (saved.ownerId == null) throw error
                        activateLocal(saved)
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (error is HttpException && error.code() in listOf(401, 403, 404)) {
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

    private suspend fun activate(auth: AuthResponse) {
        val saved = SavedSession(auth.token, auth.record.id)
        tokens.save(saved)
        activateLocal(saved)
    }

    private fun activateLocal(saved: SavedSession) {
        active = saved
        mutableSession.value = SessionState.SignedIn(checkNotNull(saved.ownerId))
        load(LocalDate.now())
    }

    fun unfinished(ownerId: String) = executions.unfinished(ExecutionAccount(origin, ownerId))

    fun execution(ownerId: String, sessionId: String) =
        executions.session(ExecutionAccount(origin, ownerId), sessionId)

    fun executionTime() = executions.now()

    fun openSection(ownerId: String, id: String) = executions.openSection(ExecutionAccount(origin, ownerId), id)

    fun measurementIds(ownerId: String, id: String) =
        executions.measurementIds(ExecutionAccount(origin, ownerId), id)

    fun changeExecution(sessionId: String, executionId: String?, state: ExecutionState) {
        val date = mutableSchedule.value.date.toString()
        executeWorkoutAction(sessionId) { account ->
            val id = executionId ?: executions.open(account, sessionId, date).id
            executions.transition(account, id, state)
        }
    }

    fun resetExecution(execution: WorkoutExecution) =
        executeWorkoutAction(execution.sessionId) { account ->
            executions.reset(account, execution.id)
        }

    fun startSection(execution: WorkoutExecution, key: String, label: String, previousSectionId: String? = null) =
        executeWorkoutAction(execution.sessionId) { account ->
            executions.startSection(
                account, execution.id, UUID.randomUUID().toString(), SectionTarget.Component(key), label,
                previousSectionId,
            )
        }

    fun stopSection(execution: WorkoutExecution, section: TimerSection) =
        executeWorkoutAction(execution.sessionId) { account ->
            executions.stopSection(account, execution.id, section.id)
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
                action(ExecutionAccount(origin, ownerId))
                mutableExecutionAction.value = ExecutionActionState()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                val message = if (error is IllegalStateException) error.message else null
                mutableExecutionAction.value = ExecutionActionState(
                    sessionId, error = message ?: "Could not save the workout. Try again.",
                )
            }
        }
    }

    fun load(date: LocalDate = mutableSchedule.value.date) {
        val auth = active ?: return
        val previous = scheduleJob
        previous?.cancel()
        mutableSchedule.value = ScheduleState(date, loading = true)
        scheduleJob = viewModelScope.launch {
            previous?.join()
            val day = ScheduleDay(origin, checkNotNull(auth.ownerId), date.toString())
            try {
                mutableSchedule.value = ScheduleState(date, repository.refresh(day, auth.token))
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (error is HttpException && error.code() in listOf(401, 403)) {
                    endSession("Your session expired. Sign in again.")
                } else {
                    val cached = try {
                        repository.cached(day)
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        emptyList()
                    }
                    mutableSchedule.value = ScheduleState(date, cached, error = true)
                }
            }
        }
    }

    fun signOut() = endSession()

    private fun endSession(message: String? = null) {
        val ownerId = active?.ownerId ?: return
        active = null
        mutableSession.value = SessionState.Checking
        mutableSchedule.value = ScheduleState()
        val previous = scheduleJob
        val execution = executionJob
        mutableExecutionAction.value = ExecutionActionState()
        authJob = viewModelScope.launch {
            previous?.cancelAndJoin()
            execution?.cancelAndJoin()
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
