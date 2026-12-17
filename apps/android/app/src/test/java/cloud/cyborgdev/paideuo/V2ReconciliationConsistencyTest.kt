package cloud.cyborgdev.paideuo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertFalse
import org.junit.Test

/** Conflicting server snapshots must never be mistaken for a reconciled device set. */
class V2ReconciliationConsistencyTest {
    private val deviceKey = "android:11111111-1111-4111-8111-111111111111"
    private val otherKey = "android:22222222-2222-4222-8222-222222222222"

    private fun inventory(
        reported: Boolean = true,
        unknown: List<String> = emptyList(),
    ) = V2ProvisionalDeviceInventory(
        schemaVersion = 2, kind = "v2_provisional_device_inventory",
        programId = "p", declaredDeviceCount = 1,
        unreportedDeclaredDeviceCount = if (reported) 0 else 1,
        unknownReportKeys = unknown,
        devices = listOf(V2DeclaredDevice(deviceKey, "Phone", "declaration", reported,
            if (reported) 1 else null, false, false)),
        ready = false, enrolledDeviceSetVerified = false,
        executionEnabled = false, completionEnabled = false,
        offlineSyncAuthority = "unverified",
    )

    private fun diagnostics(
        missing: List<String> = emptyList(),
        unknown: List<String> = emptyList(),
        stale: List<String> = emptyList(),
        reportedCount: Int = 1,
        evidence: List<V2UnreceiptedEvidence> = emptyList(),
        terminal: List<V2TerminalDeviceEvidence> = emptyList(),
    ) = V2DeviceReconciliationDiagnostics(
        schemaVersion = 2, kind = "v2_device_reconciliation_diagnostics",
        programId = "p", publicationHash = "a".repeat(64),
        declaredDeviceCount = 1, reportedDeviceCount = reportedCount,
        missingDeviceKeys = missing, unknownReportKeys = unknown,
        staleDeviceKeys = stale, pendingAttemptCount = evidence.size,
        unreceiptedEvidence = evidence, terminalDevices = terminal,
        issues = listOf(V2ReconciliationIssue("complete_device_enrollment_cannot_be_inferred")),
        ready = false, executionEnabled = false, completionEnabled = false,
        enrolledDeviceSetVerified = false, offlineSyncAuthority = "unverified",
    )

    private fun review(
        diagnostic: V2DeviceReconciliationDiagnostics,
        inventory: V2ProvisionalDeviceInventory = inventory(),
    ) = reviewV2Reconciliation(diagnostic, inventory, emptyList(), deviceKey)

    @Test fun consistentSnapshotsRemainReadOnly() {
        val review = review(diagnostics())
        assertEquals("p", review.programId)
        assertFalse(review.safeToCutover)
    }

    @Test fun unreportedDeviceMustAppearAmongMissingKeys() {
        assertThrows(IllegalArgumentException::class.java) {
            review(diagnostics(), inventory(reported = false))
        }
        assertFalse(review(
            diagnostics(missing = listOf(deviceKey), reportedCount = 0),
            inventory(reported = false),
        ).safeToCutover)
    }

    @Test fun declaredDeviceCannotAlsoBeUnknown() {
        assertThrows(IllegalArgumentException::class.java) {
            review(diagnostics(unknown = listOf(deviceKey)))
        }
    }

    @Test fun staleDeviceRequiresServerReportIncludingUnknownDevices() {
        assertThrows(IllegalArgumentException::class.java) {
            review(diagnostics(stale = listOf(otherKey)))
        }
        assertFalse(review(diagnostics(stale = listOf(otherKey),
            unknown = listOf(otherKey), reportedCount = 2),
            inventory(unknown = listOf(otherKey))).safeToCutover)
        assertThrows(IllegalArgumentException::class.java) {
            review(diagnostics(stale = listOf(deviceKey), reportedCount = 0),
                inventory(reported = false))
        }
    }

    @Test fun unknownReportsMustAgreeAcrossSnapshots() {
        assertThrows(IllegalArgumentException::class.java) {
            review(diagnostics(unknown = listOf(otherKey)))
        }
    }

    @Test fun reportCountCannotExcludeKnownReports() {
        assertThrows(IllegalArgumentException::class.java) {
            review(diagnostics(reportedCount = 0))
        }
    }

    private fun terminal(
        disposition: String = "lost",
        replacement: String? = null,
        replacementDeclared: Boolean = false,
        pending: List<String> = emptyList(),
        observed: Boolean = true,
        resolved: Boolean = false,
    ) = V2TerminalDeviceEvidence(
        deviceKey = deviceKey,
        disposition = disposition,
        replacementDeviceKey = replacement,
        replacementDeclared = replacementDeclared,
        lastQueueObserved = observed,
        lastReportedPendingAttemptCount = pending.size,
        pendingAttemptIds = pending,
        offlineEvidenceResolved = resolved,
        safeToRetire = false,
    )

    @Test fun lostDeviceEvidenceSurvivesReviewWithoutGrantingCutover() {
        val item = terminal(pending = listOf("exec:attempt"))
        val result = review(diagnostics(terminal = listOf(item)))
        assertEquals(listOf(item), result.terminalDevices)
        assertFalse(result.safeToCutover)
    }

    @Test fun forgedLifecycleClosureIsRejected() {
        assertThrows(IllegalArgumentException::class.java) {
            review(diagnostics(terminal = listOf(terminal(resolved = true))))
        }
    }

    @Test fun replacementMustAgreeWithDeclaredInventory() {
        assertThrows(IllegalArgumentException::class.java) {
            review(diagnostics(terminal = listOf(terminal(
                disposition = "replaced", replacement = otherKey,
                replacementDeclared = true,
            ))))
        }
        val result = review(diagnostics(terminal = listOf(terminal(
            disposition = "replaced", replacement = otherKey,
            replacementDeclared = false,
        ))))
        assertFalse(result.safeToCutover)
    }

    @Test fun queueClaimWithoutObservationIsRejected() {
        assertThrows(IllegalArgumentException::class.java) {
            review(diagnostics(terminal = listOf(terminal(
                pending = listOf("exec:attempt"), observed = false,
            ))))
        }
    }

    @Test fun unreceiptedEvidenceRequiresBothIdentities() {
        assertThrows(IllegalArgumentException::class.java) {
            review(diagnostics(evidence = listOf(V2UnreceiptedEvidence("", "attempt"))))
        }
        assertThrows(IllegalArgumentException::class.java) {
            review(diagnostics(evidence = listOf(V2UnreceiptedEvidence(deviceKey, ""))))
        }
    }
}
