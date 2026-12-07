package cloud.cyborgdev.paideuo

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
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

class PlannerViewModel(
    private val origin: String,
    private val api: PaideuoApi,
    private val tokens: TokenStore,
    private val repository: ScheduleRepository,
) : ViewModel() {
    private val mutableSession = MutableStateFlow<SessionState>(SessionState.Checking)
    val session = mutableSession.asStateFlow()
    private val mutableSchedule = MutableStateFlow(ScheduleState())
    val schedule = mutableSchedule.asStateFlow()
    private var active: AuthResponse? = null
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
                val token = tokens.read()
                if (token == null) {
                    mutableSession.value = SessionState.SignedOut()
                } else {
                    activate(api.refresh(token))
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
        tokens.save(auth.token)
        active = auth
        mutableSession.value = SessionState.SignedIn(auth.record.id)
        load(LocalDate.now())
    }

    fun load(date: LocalDate = mutableSchedule.value.date) {
        val auth = active ?: return
        val previous = scheduleJob
        previous?.cancel()
        mutableSchedule.value = ScheduleState(date, loading = true)
        scheduleJob = viewModelScope.launch {
            previous?.join()
            val day = ScheduleDay(origin, auth.record.id, date.toString())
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
        val ownerId = active?.record?.id ?: return
        active = null
        mutableSession.value = SessionState.Checking
        mutableSchedule.value = ScheduleState()
        val previous = scheduleJob
        authJob = viewModelScope.launch {
            previous?.cancelAndJoin()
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
