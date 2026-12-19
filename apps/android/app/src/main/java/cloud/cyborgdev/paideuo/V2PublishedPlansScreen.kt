package cloud.cyborgdev.paideuo

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.key
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun V2PublishedPlansScreen(
    ownerId: String,
    loadIndex: suspend () -> V2PublishedProgramIndex,
    loadPlan: suspend (String) -> V2PublishedReview,
    onBack: () -> Unit,
    startWorkout: (suspend (String, String) -> Unit)? = null,
    rehearse: (suspend (String, V2RehearsalAction) -> V2RehearsalStatus)? = null,
    rehearseCompletion: (suspend (String, V2CompletionRehearsalAction, V2CompletionRehearsalDraft?) -> V2CompletionRehearsalStatus)? = null,
) {
    val scope = rememberCoroutineScope()
    var starting by remember(ownerId) { mutableStateOf(false) }
    var startError by remember(ownerId) { mutableStateOf(false) }
    var index by remember(ownerId) { mutableStateOf<V2PublishedProgramIndex?>(null) }
    var selected by rememberSaveable(ownerId) { mutableStateOf<String?>(null) }
    var refresh by remember(ownerId) { mutableStateOf(0) }
    var indexError by remember(ownerId) { mutableStateOf(false) }
    var detail by remember(ownerId, selected, refresh) { mutableStateOf<V2PublishedReview?>(null) }
    var detailError by remember(ownerId, selected, refresh) { mutableStateOf(false) }
    LaunchedEffect(ownerId, refresh) {
        index = null
        indexError = false
        try {
            index = loadIndex()
            if (index?.programs?.none { it.programId == selected } == true) selected = null
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { indexError = true }
    }
    LaunchedEffect(ownerId, selected, refresh) {
        val id = selected ?: return@LaunchedEffect
        try { detail = loadPlan(id) }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { detailError = true }
    }
    PaideuoScreen(header = { PaideuoHeader("Settings", onBack) }) {
        PaideuoTitle("Published plans", "V2", if (detail?.runtime?.enabled == true) "Workout execution available" else "Read only · workout execution is disabled")
        if (startError) Text("Could not start this V2 workout. Check connection and finish any open workout.", color = MaterialTheme.colorScheme.error)
        if (rehearse != null) selected?.let { programId ->
            key(ownerId, programId) {
                V2DeviceRehearsalPanel { action -> rehearse(programId, action) }
            }
        }
        if (rehearseCompletion != null) selected?.let { programId ->
            key(ownerId, programId, "completion-rehearsal") {
                V2CompletionRehearsalPanel { action, draft -> rehearseCompletion(programId, action, draft) }
            }
        }
        if (indexError) {
            Text("Published plans unavailable.", color = MaterialTheme.colorScheme.error)
            WorkoutSecondaryButton("Retry") { refresh++ }
        } else if (index == null) {
            Text("Loading published plans…")
        } else {
            val programs = checkNotNull(index)
            if (programs.unresolvedRecordCount > 0) {
                Text("Some publication records require reconciliation.", color = MaterialTheme.colorScheme.error)
            }
            if (programs.programs.isEmpty()) Text("No published plans.")
            programs.programs.forEach { program ->
                WorkoutSecondaryButton(program.name + " · " + program.publishedCount) {
                    selected = program.programId
                }
            }
            if (selected != null) {
                if (detailError) {
                    Text("Published plan unavailable or inconsistent.", color = MaterialTheme.colorScheme.error)
                    WorkoutSecondaryButton("Retry") { refresh++ }
                } else if (detail == null) Text("Loading plan…")
                else {
                    val review = checkNotNull(detail)
                    if (review.conflictingAttemptCount > 0) {
                        Text("${review.conflictingAttemptCount} local V2 attempts do not match this publication. Their evidence is retained.",
                            color = MaterialTheme.colorScheme.error)
                    }
                    if (review.items.isEmpty()) Text("No published workouts.")
                    review.items.forEach { item ->
                        PaideuoPanel {
                            Text(item.plannedLocalDate, style = MaterialTheme.typography.titleLarge)
                            Text("${item.timezone} · Revision ${item.revision}")
                            item.members.sortedBy { it.order }.forEach { member ->
                                Text(member.reviewTitle(), style = MaterialTheme.typography.titleMedium)
                                Text("${member.trackKey} · Prescription v${member.prescriptionVersion} · " +
                                    if (member.required) "Required" else "Optional",
                                    style = MaterialTheme.typography.bodySmall)
                                member.reviewActivity()?.let { Text(it) }
                                member.reviewRecoveryAssignment()?.let { Text(it) }
                            }
                            Text("Execution: ${item.executionId}", style = MaterialTheme.typography.bodySmall)
                            if (review.runtime?.completedExecutionIds?.contains(item.executionId) == true) {
                                Text("Completed")
                            } else if (review.runtime?.enabled == true && startWorkout != null) {
                                WorkoutSecondaryButton("Start or resume workout", enabled = !starting) {
                                    starting = true
                                    startError = false
                                    scope.launch {
                                        try { startWorkout(item.programId, item.executionId) }
                                        catch (error: CancellationException) { throw error }
                                        catch (_: Exception) { startError = true }
                                        finally { starting = false }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

