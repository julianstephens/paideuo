package cloud.cyborgdev.paideuo

import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test

class V2StagingContractTest {
    private val payload = """
      {
        "schemaVersion":2,"kind":"v2_execution_staging_collection",
        "programId":"program1","executionEnabled":false,
        "offlineSyncAuthority":"unverified",
        "items":[{
          "schemaVersion":2,"kind":"v2_execution_staging","state":"staged",
          "stagingId":"stage1","programId":"program1",
          "logicalKey":"v2-host:primary:climb:1","hostIdentity":"primary:climb:1",
          "plannedLocalDate":"2027-01-06","timezone":"America/New_York",
          "revision":1,"executionEnabled":false,"completionEnabled":false,
          "offlineSyncAuthority":"unverified","members":[{
            "contributionIdentity":"primary:climb:1","trackKey":"primary",
            "sourceRuleKey":"climb","recurrenceOrdinal":1,
            "prescriptionVersion":2,
            "prescriptionSnapshot":{"title":"Climbing"},
            "order":0,"required":true,"durationMinutes":90,"equipment":["wall"]
          }]
        }]
      }
    """.trimIndent()

    @Test
    fun validStagingPreservesSourceIdentityButNeverBecomesExecutable() {
        val envelope = apiJson.decodeFromString<V2StagingEnvelope>(payload)
            .requireReadOnlyContract()
        assertFalse(envelope.executionEnabled)
        assertEquals("stage1", envelope.items.single().stagingId)
        assertEquals("primary:climb:1",
            envelope.items.single().members.single().contributionIdentity)
        assertEquals(2, envelope.items.single().members.single().prescriptionVersion)
    }

    @Test
    fun refusesServerClaimThatStagingIsAnExecutableWorkout() {
        for (corrupt in listOf(
            payload.replace("\"executionEnabled\":false", "\"executionEnabled\":true"),
            payload.replace("\"completionEnabled\":false", "\"completionEnabled\":true"),
            payload.replace("\"offlineSyncAuthority\":\"unverified\"",
                "\"offlineSyncAuthority\":\"confirmed\""),
            payload.replace("\"state\":\"staged\"", "\"state\":\"published\""),
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                apiJson.decodeFromString<V2StagingEnvelope>(corrupt)
                    .requireReadOnlyContract()
            }
        }
    }

    @Test
    fun rejectsDuplicateSourceContributionsBeforeAnyFutureExecutionMapping() {
        val envelope = apiJson.decodeFromString<V2StagingEnvelope>(payload)
        val member = envelope.items.single().members.single()
        val duplicated = envelope.copy(items = listOf(
            envelope.items.single().copy(members = listOf(member, member))))
        assertThrows(IllegalArgumentException::class.java) {
            duplicated.requireReadOnlyContract()
        }
    }
}
