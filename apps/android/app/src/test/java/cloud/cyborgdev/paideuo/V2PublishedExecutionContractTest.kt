package cloud.cyborgdev.paideuo

import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class V2PublishedExecutionContractTest {
    private val published = """
        {
          "schemaVersion":2,"kind":"v2_published_execution","state":"published",
          "programId":"program1","executionId":"exec1","stagingId":"stage1",
          "logicalKey":"v2-host:primary:climb:1","hostIdentity":"primary:climb:1",
          "plannedLocalDate":"2027-01-06","timezone":"America/New_York",
          "revision":1,"offlineSyncAuthority":"unverified",
          "executionEnabled":false,"completionEnabled":false,
          "members":[{
            "contributionIdentity":"primary:climb:1","componentKey":"component1",
            "trackKey":"primary","sourceRuleKey":"climb","recurrenceOrdinal":1,
            "prescriptionVersion":2,"prescriptionSnapshot":{"title":"Climbing"},
            "order":0,"required":true
          }]
        }
    """.trimIndent()

    private fun contract(): V2PublishedExecution =
        apiJson.decodeFromString<V2PublishedExecution>(published).requireCutoverSafety()

    @Test
    fun publishedIdentityRemainsSeparateFromStageAndCannotYetExecute() {
        val workout = contract()
        assertEquals("exec1", workout.executionId)
        assertEquals("stage1", workout.stagingId)
        assertEquals(false, workout.executionEnabled)
        assertEquals(V2ReconciliationDecision.OBSERVE_ONLY,
            reconcileV2Published(null, workout, emptyList()))
    }

    @Test
    fun falseSyncAuthorityAndExecutionClaimsAreRejected() {
        for (corrupt in listOf(
            contract().copy(executionEnabled = true),
            contract().copy(completionEnabled = true),
            contract().copy(offlineSyncAuthority = "confirmed"),
            contract().copy(executionId = "stage1"),
            contract().copy(revision = 0),
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                corrupt.requireCutoverSafety()
            }
        }
    }

    @Test
    fun failedIdentityMatchAndRevisionRollbackNeverOverwriteExistingExecution() {
        val current = contract()
        assertEquals(V2ReconciliationDecision.REJECT,
            reconcileV2Published(current, current.copy(executionId = "other"), emptyList()))
        assertEquals(V2ReconciliationDecision.REJECT,
            reconcileV2Published(current.copy(revision = 2), current, emptyList()))
    }

    @Test
    fun completedOfflineAttemptSurvivesRemoteReschedule() {
        val current = contract()
        val attempt = WorkoutExecution(
            id = "local-attempt", origin = "https://example.test", ownerId = "owner1",
            sessionId = v2RuntimeSessionId("exec1"), scheduledDate = "2027-01-06",
            prescriptionJson = """{"title":"Climbing"}""",
            revision = "v2-r1", state = ExecutionState.finished,
        )
        assertEquals(V2ReconciliationDecision.PRESERVE_LOCAL,
            reconcileV2Published(current, current.copy(
                revision = 2, plannedLocalDate = "2027-01-07"), listOf(attempt)))
        assertEquals(V2ReconciliationDecision.PRESERVE_LOCAL,
            reconcileV2Published(current, current, listOf(attempt)))
    }

    @Test
    fun duplicateComponentKeysAreBlockedBeforeExecution() {
        val current = contract()
        assertThrows(IllegalArgumentException::class.java) {
            current.copy(members = current.members + current.members[0].copy(
                contributionIdentity = "sat:mobility:1", order = 1)).requireCutoverSafety()
        }
    }
}
