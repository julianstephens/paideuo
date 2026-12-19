package cloud.cyborgdev.paideuo

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import java.io.IOException
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import retrofit2.HttpException

internal enum class V2CompletionRehearsalAction(val label: String) {
    INSPECT("Inspect completion journal"),
    PREPARE("Prepare next test completion (online)"),
    SAVE("Save prepared completion locally"),
    SUBMIT("Submit or replay latest completion"),
    DROP_ACK("Submit and discard acknowledgement"),
    PARITY("Inspect completion receipt parity"),
    DRAIN("Drain matching completion receipts"),
    CONFLICT("Verify conflict rejection"),
}

internal data class V2CompletionRehearsalDraft(
    val account: ExecutionAccount,
    val published: V2PublishedExecution,
    val attempt: V2CompletionAttempt,
)

internal data class V2CompletionRehearsalStatus(
    val localCount: Int,
    val pendingCount: Int,
    val latestState: String?,
    val latestPayloadDigest: String?,
    val draft: V2CompletionRehearsalDraft? = null,
    val ackStatus: String? = null,
    val discardedAcknowledgement: Boolean = false,
    val parity: V2ReceiptParityPreview? = null,
    val drained: Int? = null,
    val conflictsRejected: Int? = null,
)

// The same Room repository and receipt drainer are exercised, in a namespace
// that cannot be read as normal device/production evidence. No V1 writes.
internal fun completionRehearsalAccount(account: ExecutionAccount) =
    account.copy(origin = account.origin + "#pmv2-completion-rehearsal")

private fun rehearsalDigest(value: String) = MessageDigest.getInstance("SHA-256")
    .digest(value.toByteArray(Charsets.UTF_8))
    .joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }

internal fun buildCompletionRehearsalDraft(
    account: ExecutionAccount, item: V2PublishedExecution, seal: V2PublicationSeal,
    attemptId: String = "rehearsal-${UUID.randomUUID()}", now: Instant = Instant.now(),
): V2CompletionRehearsalDraft {
    item.requireCutoverSafety()
    require(seal.executionId == item.executionId && seal.snapshotHash.matches(Regex("[0-9a-f]{64}")))
    val evidence = JsonObject(mapOf("rehearsal" to JsonPrimitive(true)))
    val attempt = V2CompletionAttempt(
        2, "v2_completion_attempt", item.programId, item.executionId, item.logicalKey,
        item.revision, attemptId, "complete:$attemptId", "finished", seal.snapshotHash,
        now.toString(), 0, item.members.sortedBy { it.order }.map {
            V2ComponentResultEvidence(it.componentKey, it.contributionIdentity,
                rehearsalDigest(evidence.toString()), evidence)
        },
    )
    verifyV2CompletionAttempt(attempt, item)
    return V2CompletionRehearsalDraft(account, item, attempt)
}

internal class V2CompletionRehearsal(
    private val api: PaideuoApi,
    private val database: ScheduleDatabase,
    private val debug: Boolean = BuildConfig.DEBUG,
) {
    suspend fun run(
        account: ExecutionAccount, programId: String, token: String,
        action: V2CompletionRehearsalAction, prepared: V2CompletionRehearsalDraft? = null,
    ): V2CompletionRehearsalStatus {
        require(isV2DeviceRehearsalAllowed(debug, account.origin))
        require(programId.isNotBlank())
        val scoped = completionRehearsalAccount(account)
        val dao = database.v2Offline()
        val journal = V2OfflineRepository(database)
        suspend fun rows() = dao.attempts(scoped.origin, scoped.ownerId, programId)
        fun latest(rows: List<V2OfflineAttempt>) =
            rows.maxWithOrNull(compareBy<V2OfflineAttempt>({ it.createdAtMs }, { it.attemptId }))
        suspend fun plan(): V2PublishedExecutionEnvelope =
            api.v2CompletionRehearsalPlan(token, programId).also {
                inspectV2PublishedPlan(programId, it, emptyList())
            }
        val reader = V2ReceiptParityReader(database, api, api::v2RehearsalReceiptParity)
        var draft: V2CompletionRehearsalDraft? = null
        var status: String? = null
        var discarded = false
        var parity: V2ReceiptParityPreview? = null
        var drained: Int? = null
        var rejected: Int? = null
        when (action) {
            V2CompletionRehearsalAction.INSPECT -> Unit
            V2CompletionRehearsalAction.PREPARE -> {
                val existing = rows()
                require(existing.none { it.state == "pending" })
                val envelope = plan()
                val item = envelope.items.sortedBy { it.executionId }
                    .first { e -> existing.none { it.executionId == e.executionId } }
                draft = buildCompletionRehearsalDraft(account, item,
                    envelope.seals.single { it.executionId == item.executionId })
            }
            V2CompletionRehearsalAction.SAVE -> {
                val selected = checkNotNull(prepared)
                require(selected.account == account && selected.attempt.programId == programId)
                require(rows().none { it.state == "pending" && it.attemptId != selected.attempt.attemptId })
                journal.stage(scoped, selected.published, selected.attempt, System.currentTimeMillis())
            }
            V2CompletionRehearsalAction.SUBMIT, V2CompletionRehearsalAction.DROP_ACK -> {
                val stored = checkNotNull(latest(rows()))
                if (action == V2CompletionRehearsalAction.DROP_ACK) require(stored.state == "pending")
                val attempt = apiJson.decodeFromString<V2CompletionAttempt>(stored.payloadJson)
                val envelope = plan()
                val item = envelope.items.single { it.executionId == attempt.executionId }
                require(envelope.seals.single { it.executionId == item.executionId }.snapshotHash == attempt.snapshotHash)
                verifyV2CompletionAttempt(attempt, item)
                require(stored.attemptId == attempt.attemptId && stored.operationId == attempt.operationId &&
                    stored.executionId == attempt.executionId && attempt.programId == programId)
                val ack = api.v2SubmitRehearsalCompletion(token, programId, item.executionId, attempt)
                require(verifyV2CompletionAck(attempt, ack, item) == V2AttemptAckDecision.SAFE_TO_MARK_SYNCED)
                if (action == V2CompletionRehearsalAction.DROP_ACK) {
                    // The server committed and returned a valid receipt. Deterministically
                    // discard it before the Room acknowledgement transition, as a lost
                    // client acknowledgement. No receipt ID is saved or exposed.
                    discarded = true
                } else {
                    journal.acknowledge(scoped, item, attempt.attemptId, ack)
                    status = ack.status
                }
            }
            V2CompletionRehearsalAction.PARITY -> parity = reader.inspect(scoped, programId, token)
            V2CompletionRehearsalAction.DRAIN -> {
                val result = V2ReceiptDrainer(database, api, api::v2RehearsalReceiptParity)
                    .reconcile(scoped, programId, token)
                drained = result.newlyAcknowledgedAttempts
                require(result.newlyAcknowledgedReports == 0 && !result.safeToCutover)
                parity = reader.inspect(scoped, programId, token)
            }
            V2CompletionRehearsalAction.CONFLICT -> {
                val before = rows()
                val stored = checkNotNull(latest(before))
                require(stored.state == "acknowledged")
                val attempt = apiJson.decodeFromString<V2CompletionAttempt>(stored.payloadJson)
                val prior = reader.inspect(scoped, programId, token)
                require(prior.results.any { it.attemptId == stored.attemptId && it.status == "matched_acknowledged" })
                val bad = listOf(
                    attempt.copy(finishedAt = Instant.parse(attempt.finishedAt).plusSeconds(1).toString()),
                    attempt.copy(snapshotHash = if (attempt.snapshotHash == "0".repeat(64)) "1".repeat(64) else "0".repeat(64)),
                    attempt.copy(executionId = "foreign-rehearsal-execution"),
                )
                bad.forEach {
                    try {
                        api.v2SubmitRehearsalCompletion(token, programId, stored.executionId, it)
                        error("Conflicting evidence was accepted.")
                    } catch (e: HttpException) { require(e.code() == 409) }
                }
                require(rows() == before)
                parity = reader.inspect(scoped, programId, token)
                require(parity == prior)
                rejected = bad.size
            }
        }
        val local = rows()
        val last = latest(local)
        return V2CompletionRehearsalStatus(local.size, local.count { it.state == "pending" },
            last?.state, last?.let { rehearsalDigest(it.payloadJson) }, draft, status,
            discarded, parity, drained, rejected)
    }
}

@Composable
internal fun V2CompletionRehearsalPanel(
    run: suspend (V2CompletionRehearsalAction, V2CompletionRehearsalDraft?) -> V2CompletionRehearsalStatus,
) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf<V2CompletionRehearsalDraft?>(null) }
    var status by remember { mutableStateOf<V2CompletionRehearsalStatus?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    PaideuoPanel {
        Text("Offline completion rehearsal", style = MaterialTheme.typography.titleMedium)
        Text("Disposable candidate · synthetic result evidence only. Execution, completion and cutover remain disabled.")
        draft?.let { Text("Prepared: ${it.published.plannedLocalDate} · ${it.attempt.componentResults.size} components. Disconnect before saving.") }
        V2CompletionRehearsalAction.entries.forEach { action ->
            OutlinedButton(enabled = !busy && (action != V2CompletionRehearsalAction.SAVE || draft != null) &&
                (action != V2CompletionRehearsalAction.PREPARE || draft == null), onClick = {
                busy = true
                error = null
                status = null
                scope.launch {
                    try {
                        val result = run(action, draft)
                        status = result
                        if (action == V2CompletionRehearsalAction.PREPARE) draft = result.draft
                        if (action == V2CompletionRehearsalAction.SAVE) draft = null
                    } catch (e: CancellationException) { throw e }
                    catch (e: Exception) {
                        val reason = when (e) {
                            is HttpException -> "HTTP ${e.code()}"
                            is IOException -> "Network or local I/O failed"
                            else -> "Protocol or local journal validation failed"
                        }
                        error = "${action.label}: $reason. Inspect journal before retrying."
                    } finally { busy = false }
                }
            }) { Text(action.label) }
        }
        if (busy) Text("Working…")
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        status?.let { s ->
            Text("Local attempts: ${s.localCount}; pending: ${s.pendingCount}; latest: ${s.latestState ?: "none"}")
            s.latestPayloadDigest?.let { Text("Latest payload SHA-256: $it", style = MaterialTheme.typography.bodySmall) }
            s.ackStatus?.let { Text("Receipt status: $it") }
            if (s.discardedAcknowledgement) Text("Server acknowledgement discarded before local commit.")
            s.drained?.let { Text("Newly acknowledged attempts: $it") }
            s.conflictsRejected?.let { Text("Conflicting submissions rejected: $it") }
            s.parity?.let { r ->
                Text("Server receipts: ${r.serverReceiptCount}; unverifiable: ${r.unverifiableServerReceiptCount}; server-only: ${r.serverReceiptsNotRepresentedCount}")
                Text("Parity: pending ${r.results.count { it.status == "matched_pending" }}; acknowledged ${r.results.count { it.status == "matched_acknowledged" }}; unmatched ${r.results.count { !it.status.startsWith("matched_") }}")
            }
        }
    }
}
