package cloud.cyborgdev.paideuo

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class V2PublishedPlanReaderTest {
    private val hash = "a".repeat(64)
    private val member = V2PublishedMember("contribution", "component", "track", "rule",
        1, 2, JsonObject(mapOf("title" to JsonPrimitive("Rest day"))), 0, true)
    private val item = V2PublishedExecution(2, "v2_published_execution", "published",
        "p", "e", "s", "l", "h", "2027-01-09", "America/New_York",
        1, "unverified", false, false, listOf(member))
    private val envelope = V2PublishedExecutionEnvelope(2, "v2_published_execution_collection",
        "p", false, false, "unverified", listOf(item), listOf(V2PublicationSeal("e", hash)))
    private fun attempt(snapshotHash: String = hash): V2OfflineAttempt {
        val payload = V2CompletionAttempt(2, "v2_completion_attempt", "p", "e", "l",
            1, "a", "op", "finished", snapshotHash, "2027-01-09T12:00:00Z", 1000,
            listOf(V2ComponentResultEvidence("component", "contribution", hash)))
        return V2OfflineAttempt("https://example.test", "owner", "p", "e", "a", "op",
            apiJson.encodeToString(payload), createdAtMs = 1)
    }

    @Test fun localEvidenceIsComparedWithoutChangingIt() {
        val pending = attempt()
        val historical = attempt("b".repeat(64)).copy(state = "acknowledged", receiptId = "receipt")
        val absent = attempt().copy(executionId = "missing")
        val result = inspectV2PublishedPlan("p", envelope, listOf(pending, historical, absent))
        assertEquals(listOf(item), result.items)
        assertEquals(2, result.conflictingAttemptCount)
        assertEquals("acknowledged", historical.state)
        assertEquals("receipt", historical.receiptId)
    }

    @Test fun requiresMatchingSealsAndOwner() {
        assertThrows(IllegalArgumentException::class.java) {
            inspectV2PublishedPlan("p", envelope.copy(seals = emptyList()), emptyList())
        }
        assertThrows(IllegalArgumentException::class.java) {
            inspectV2PublishedPlan("other", envelope, emptyList())
        }
        val index = V2PublishedProgramIndex(2, "v2_published_program_index", "owner",
            listOf(V2PublishedProgram("p", "Plan", 1)), 0, false, false, "unverified")
        assertThrows(IllegalArgumentException::class.java) { index.requireOwner("other") }
    }

    @Test fun recoveryIsNeverInferredFromTitle() {
        assertNull(member.reviewActivity())
        assertNull(member.reviewRecoveryAssignment())
        val recovery = member.copy(prescriptionSnapshot = JsonObject(mapOf(
            "type" to JsonPrimitive("recovery"), "recoveryAssignment" to
                JsonObject(mapOf("kind" to JsonPrimitive("one_off"))))))
        assertEquals("Recovery", recovery.reviewActivity())
        assertEquals("One-off recovery assignment", recovery.reviewRecoveryAssignment())
    }
    @Test fun migratedSessionTypeIsExplicitActivityEvidence() {
        for (type in listOf("climbing", "strength", "conditioning", "mobility", "other", "rest", "unknown")) {
            val snapshot = JsonObject(mapOf("sessionType" to JsonPrimitive(type)))
            val migrated = member.copy(prescriptionSnapshot = snapshot)
            val read = inspectV2PublishedPlan("p", envelope.copy(items = listOf(item.copy(members = listOf(migrated)))), emptyList())
                .items.single().members.single()
            assertEquals(snapshot, read.prescriptionSnapshot)
            assertEquals(when (type) {
                "rest" -> "Rest"
                "unknown" -> null
                else -> "Training"
            }, read.reviewActivity())
            assertNull(read.reviewRecoveryAssignment())
        }
        val native = member.copy(prescriptionSnapshot = JsonObject(mapOf(
            "sessionType" to JsonPrimitive("mobility"), "type" to JsonPrimitive("recovery"))))
        assertEquals("Recovery", native.reviewActivity())
        assertNull(native.copy(prescriptionSnapshot = JsonObject(mapOf(
            "sessionType" to JsonPrimitive("strength"), "type" to JsonPrimitive("unknown")))).reviewActivity())
    }
}
