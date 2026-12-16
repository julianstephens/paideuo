package cloud.cyborgdev.paideuo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import kotlinx.serialization.decodeFromString

class V2CompletionProtocolTest {
    private val publishedPayload = """
      {
        "schemaVersion":2,"kind":"v2_published_execution","state":"published",
        "programId":"program1","executionId":"exec1","stagingId":"stage1",
        "logicalKey":"v2-host:climb:1","hostIdentity":"climb:1",
        "plannedLocalDate":"2027-01-06","timezone":"America/New_York",
        "revision":1,"offlineSyncAuthority":"unverified",
        "executionEnabled":false,"completionEnabled":false,
        "members":[{
          "contributionIdentity":"climb:1","componentKey":"v2-member:climb:1",
          "trackKey":"primary","sourceRuleKey":"climb","recurrenceOrdinal":1,
          "prescriptionVersion":2,"prescriptionSnapshot":{"title":"Climbing"},
          "order":0,"required":true
        }]
      }
    """.trimIndent()
    private fun published() =
        apiJson.decodeFromString<V2PublishedExecution>(publishedPayload)
    private fun request() = V2CompletionAttempt(
        schemaVersion = 2, kind = "v2_completion_attempt",
        programId = "program1", executionId = "exec1",
        logicalKey = "v2-host:climb:1", executionRevision = 1,
        attemptId = "local-attempt", operationId = "sync-operation",
        state = "finished", snapshotHash = "a".repeat(64),
        finishedAt = "2027-01-06T19:00:00Z", elapsedMs = 3600000,
        componentResults = listOf(V2ComponentResultEvidence(
            componentKey = "v2-member:climb:1",
            contributionIdentity = "climb:1", resultHash = "b".repeat(64))),
    )
    private fun ack() = V2CompletionAck(
        schemaVersion = 2, kind = "v2_completion_ack",
        programId = "program1", executionId = "exec1",
        executionRevision = 1, attemptId = "local-attempt",
        operationId = "sync-operation", snapshotHash = "a".repeat(64),
        status = "accepted", receiptId = "receipt-1",
        confirmedComponents = listOf(V2ConfirmedComponent(
            componentKey = "v2-member:climb:1", resultHash = "b".repeat(64))),
    )

    @Test
    fun exactDurableReceiptCanConfirmAnAttempt() {
        assertEquals(V2AttemptAckDecision.SAFE_TO_MARK_SYNCED,
            verifyV2CompletionAck(request(), ack(), published()))
    }

    @Test
    fun mismatchedIdentityOrRevisionCannotReconcile() {
        for (modified in listOf(
            request().copy(executionId = "another"),
            request().copy(executionRevision = 2),
            request().copy(componentResults = listOf(
                request().componentResults.single().copy(contributionIdentity = "other"))),
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                verifyV2CompletionAttempt(modified, published())
            }
        }
    }

    @Test
    fun successfulHttpLikeResponsesWithoutExactReceiptPreserveLocalEvidence() {
        val modified = listOf(
            ack().copy(receiptId = null),
            ack().copy(confirmedComponents = emptyList()),
            ack().copy(confirmedComponents = listOf(
                V2ConfirmedComponent("v2-member:climb:1", "c".repeat(64)))),
            ack().copy(status = "conflict"),
            ack().copy(status = "rejected"),
        )
        modified.forEach {
            assertEquals(V2AttemptAckDecision.PRESERVE_LOCAL,
                verifyV2CompletionAck(request(), it, published()))
        }
    }

    @Test
    fun acknowledgementForAnotherAttemptIsInvalid() {
        assertThrows(IllegalArgumentException::class.java) {
            verifyV2CompletionAck(request(),
                ack().copy(attemptId = "another"), published())
        }
    }
}
