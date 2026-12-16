package cloud.cyborgdev.paideuo

import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class V2PublishedExecutionEnvelopeTest {
    private val payload = """
      {
        "schemaVersion":2,"kind":"v2_published_execution_collection",
        "programId":"program1","executionEnabled":false,
        "completionEnabled":false,"offlineSyncAuthority":"unverified",
        "items":[{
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
        }]
      }
    """.trimIndent()
    private fun valid() =
        apiJson.decodeFromString<V2PublishedExecutionEnvelope>(payload)

    @Test
    fun publishedInventoryIsReadOnlyAndPreservesItsExecutionMapping() {
        val result = valid().requireReadOnlyContract()
        assertEquals("exec1", result.items.single().executionId)
        assertEquals("stage1", result.items.single().stagingId)
        assertEquals(false, result.executionEnabled)
        assertEquals(false, result.completionEnabled)
    }

    @Test
    fun forgedExecutableAuthorityIsRejectedAtBothLevels() {
        val original = valid()
        for (modified in listOf(
            original.copy(executionEnabled = true),
            original.copy(completionEnabled = true),
            original.copy(offlineSyncAuthority = "confirmed"),
            original.copy(items = listOf(original.items.single().copy(
                executionEnabled = true))),
            original.copy(items = listOf(original.items.single().copy(
                completionEnabled = true))),
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                modified.requireReadOnlyContract()
            }
        }
    }

    @Test
    fun foreignAndDuplicateExecutionIdentitiesCannotEnterInventory() {
        val original = valid()
        assertThrows(IllegalArgumentException::class.java) {
            original.copy(items = listOf(original.items.single().copy(
                programId = "another"))).requireReadOnlyContract()
        }
        assertThrows(IllegalArgumentException::class.java) {
            original.copy(items = original.items + original.items.single())
                .requireReadOnlyContract()
        }
    }
}
