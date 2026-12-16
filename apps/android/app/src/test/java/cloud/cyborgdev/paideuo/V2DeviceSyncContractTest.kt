package cloud.cyborgdev.paideuo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class V2DeviceSyncContractTest {
    private fun observation(ids: List<String> = listOf("execution-1:attempt-1")) =
        V2DeviceQueueObservation(
            deviceKey = "android-1",operationId = "report-1",
            sequence = 1,publicationHash = "a".repeat(64),
            pendingAttemptIds = ids,pendingCount = ids.size,queueHash = v2QueueHash(ids),
        )

    @Test
    fun canonicalQueueHashMatchesStandardSha256JsonStringArray() {
        assertEquals("4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
            v2QueueHash(emptyList()))
        verifyV2DeviceReport(observation())
    }

    @Test
    fun alteredOrUnsortedQueueIsRejected() {
        assertThrows(IllegalArgumentException::class.java) {
            verifyV2DeviceReport(observation().copy(pendingCount = 0))
        }
        assertThrows(IllegalArgumentException::class.java) {
            verifyV2DeviceReport(observation().copy(queueHash = "b".repeat(64)))
        }
        val ids = listOf("execution-2:attempt-2", "execution-1:attempt-1")
        assertThrows(IllegalArgumentException::class.java) {
            verifyV2DeviceReport(observation(ids))
        }
    }

    @Test
    fun reportAcknowledgementNeverGrantsExecutionAuthority() {
        val sent = observation()
        val receipt = V2DeviceQueueReceipt(
            schemaVersion = 2,kind = "v2_device_queue_receipt",
            programId = "program1",deviceKey = "android-1",
            sequence = 1,operationId = sent.operationId,
            publicationHash = sent.publicationHash,queueHash = sent.queueHash,
            pendingCount = sent.pendingCount,receiptId = "receipt-1",replayed = false,
            ready = false,offlineSyncAuthority = "unverified",
        )
        verifyV2DeviceReceipt(sent,receipt)
        assertThrows(IllegalArgumentException::class.java) {
            verifyV2DeviceReceipt(sent,receipt.copy(operationId = "other"))
        }
        assertThrows(IllegalArgumentException::class.java) {
            verifyV2DeviceReceipt(sent,receipt.copy(queueHash = "b".repeat(64)))
        }
        assertThrows(IllegalArgumentException::class.java) {
            verifyV2DeviceReceipt(sent,receipt.copy(ready = true))
        }
        val preflight = V2DeviceCutoverPreflight(
            schemaVersion = 2,kind = "v2_device_cutover_preflight",
            programId = "program1",publicationHash = sent.publicationHash,
            reportedDeviceCount = 1,devices = emptyList(),ready = false,
            executionEnabled = false,completionEnabled = false,
            offlineSyncAuthority = "unverified",enrolledDeviceSetVerified = false,
        )
        verifyV2DevicePreflight(preflight)
        assertThrows(IllegalArgumentException::class.java) {
            verifyV2DevicePreflight(preflight.copy(enrolledDeviceSetVerified = true))
        }
    }
}
