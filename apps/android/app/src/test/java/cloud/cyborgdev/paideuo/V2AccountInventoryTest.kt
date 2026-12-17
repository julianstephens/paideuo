package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.nio.file.Files
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class V2AccountInventoryTest {
    private val account = ExecutionAccount("https://example.test","owner-a")

    private fun server(devices: List<V2AccountDeviceEvidence>) = V2AccountDeviceInventory(
        2,"v2_account_device_inventory",account.ownerId,devices,0,false,false,false,false,"unverified",
    )

    private fun device(program: String, key: String, lifecycle: List<V2AccountLifecycleEvidence> = emptyList(),
                       terminal: Boolean = lifecycle.isNotEmpty()) =
        V2AccountDeviceEvidence(key,program,1,1,1,lifecycle,0,terminal,false,false)

    @Test
    fun accountsForAllLocalProgramsAndOldKeysWithoutCreatingIdentity() = runBlocking {
        val directory = Files.createTempDirectory("v2-account-inventory").toFile()
        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(context,ScheduleDatabase::class.java).build()
        try {
            val identity = V2InstallationIdentity(directory)
            val dao = db.v2Offline()
            dao.insert(V2OfflineAttempt(account.origin,account.ownerId,"program-a","exec-a","attempt-a",
                "op-a","{}",createdAtMs=1))
            dao.insert(V2OfflineAttempt(account.origin,account.ownerId,"program-b","exec-b","attempt-b",
                "op-b","{}",state="acknowledged",receiptId="ack-b",createdAtMs=2))
            dao.insert(V2OfflineAttempt(account.origin,"foreign","program-c","exec-c","attempt-c",
                "op-c","{}",createdAtMs=3))
            dao.insert(V2OfflineAttempt("https://another.test",account.ownerId,"program-d","exec-d","attempt-d",
                "op-d","{}",createdAtMs=4))
            dao.insert(V2OfflineQueueReport(account.origin,account.ownerId,"program-a","old-key",1,
                "report-a","a".repeat(64),"{}"))
            dao.insert(V2OfflineQueueReport(account.origin,account.ownerId,"program-b","old-key",2,
                "report-b","b".repeat(64),"{}",receiptId="report-ack"))
            dao.insert(V2OfflineQueueReport(account.origin,"foreign","program-c","foreign-key",1,
                "report-c","c".repeat(64),"{}"))
            db.executions().insert(WorkoutExecution("v1-local",account.origin,account.ownerId,"session-a",
                "2026-12-17","{}","revision-a",state=ExecutionState.finished))
            db.nutrition().insert(PendingNutritionWrite(account.origin,account.ownerId,"food-op",
                "logged","create",null,"{}","{}","2026-12-17",1))
            db.logWrites().put(PendingLogWrite(account.origin,account.ownerId,"checkin","2026-12-17","{}",1))
            val local = LocalInstallationInventoryReader(db,identity).inspect(account)
            assertNull(local.existingDeviceKey)
            assertTrue(directory.listFiles().orEmpty().isEmpty())
            assertEquals(listOf("program-a","program-b"),local.attempts.map { it.programId })
            assertEquals(listOf("pending","acknowledged"),local.attempts.map { it.state })
            assertEquals(listOf("program-a","program-b"),local.reports.map { it.programId })
            assertEquals(listOf("v1-local"),local.unfinishedOrUnsyncedLegacyWorkoutIds)
            assertEquals(1,local.pendingNutritionWrites)
            assertEquals(1,local.retainedLogWrites)
            val review = reviewAccountInstallations(account,local,
                server(listOf(device("program-a","old-key"))))
            assertEquals(listOf("old-key"),review.historicalLocalDeviceKeys)
            assertEquals(listOf("program-b" to "old-key"),review.localReportKeysAbsentFromServerDeclarations)
            assertEquals(2,review.unattributedAttemptCount)
            assertFalse(review.safeToCutover)
            assertEquals(2,dao.accountAttempts(account.origin,account.ownerId).size)
            assertEquals(2,dao.accountReports(account.origin,account.ownerId).size)
        } finally {
            db.close()
            directory.deleteRecursively()
        }
    }

    @Test
    fun terminalIdentityRemainsBlockedAcrossProgramBoundaries() {
        val local = LocalInstallationInventory("old-key",emptyList(),emptyList(),emptyList(),0,0,0)
        val remote = server(listOf(
            device("program-a","old-key",listOf(V2AccountLifecycleEvidence("lost",null))),
            device("program-b","old-key",terminal=true),
        ))
        val review = reviewAccountInstallations(account,local,remote)
        assertTrue(review.currentDeviceTerminal)
        assertTrue(review.currentDeviceKnown)
        assertFalse(review.safeToCutover)
        assertThrows(IllegalArgumentException::class.java) {
            verifyV2AccountInventory(account,remote.copy(ownerId="foreign"))
        }
        assertThrows(IllegalArgumentException::class.java) {
            verifyV2AccountInventory(account,remote.copy(executionEnabled=true))
        }
        assertThrows(IllegalArgumentException::class.java) {
            verifyV2AccountInventory(account,remote.copy(devices=remote.devices.map {
                it.copy(terminalAnywhere=false)
            }))
        }
    }
}
