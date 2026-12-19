package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class V2DeviceDeclarationTransportTest {
    private fun temporaryIdentity(block: (V2InstallationIdentity, File) -> Unit) {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val directory = File(context.noBackupFilesDir, "identity-${UUID.randomUUID()}")
        try {
            block(V2InstallationIdentity(directory), directory)
        } finally {
            directory.deleteRecursively()
        }
    }

    @Test
    fun stableAcrossConstructionAndRestartButNeverRegeneratedWhenCorrupt() {
        temporaryIdentity { identity, directory ->
            val initial = identity.deviceKey()
            assertTrue(initial.startsWith("android:"))
            assertEquals(initial, identity.deviceKey())
            assertEquals(initial, V2InstallationIdentity(directory).deviceKey())
            File(directory, "v2-installation-key").writeText("corrupted")
            assertThrows(IllegalStateException::class.java) {
                V2InstallationIdentity(directory).deviceKey()
            }
        }
    }

    @Test
    fun declarationReplaysStableIdentityAndRejectsForgedAuthority() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val directory = File(context.noBackupFilesDir, "declaration-${UUID.randomUUID()}")
        try {
            val identity = V2InstallationIdentity(directory)
            val key = identity.deviceKey()
            val op = "declare:$key"
            MockWebServer().use { server ->
                server.start()
                val api = createPaideuoApi(server.url("/").toString())
                val transport = V2DeviceDeclarationTransport(api, identity)
                fun receipt(verified: Boolean = false, replayed: Boolean = false) =
                    MockResponse().setResponseCode(200).addHeader("Content-Type","application/json")
                        .setBody("""
                        {
                          "schemaVersion":2,"kind":"v2_device_declaration_receipt",
                          "programId":"program-1","deviceKey":"$key",
                          "operationId":"$op","declarationId":"declaration-1",
                          "replayed":$replayed,"verified":$verified,
                          "canExecute":false,"enrolledDeviceSetVerified":false,
                          "offlineSyncAuthority":"unverified"
                        }
                        """.trimIndent())
                server.enqueue(receipt())
                val first = transport.declare("program-1","token")
                assertFalse(first.verified)
                val initialRequest = server.takeRequest(5,TimeUnit.SECONDS)!!
                assertEquals("POST",initialRequest.method)
                assertTrue(initialRequest.path!!.endsWith("/program-1/v2/devices/declare"))
                val body = initialRequest.body.readUtf8()
                assertEquals(apiJson.parseToJsonElement("""
                    {"schemaVersion":2,"kind":"v2_device_declaration",
                     "deviceKey":"$key","operationId":"$op","label":"Android"}
                """.trimIndent()), apiJson.parseToJsonElement(body))

                server.enqueue(receipt(replayed=true))
                val repeat = V2DeviceDeclarationTransport(api, V2InstallationIdentity(directory))
                    .declare("program-1","token")
                assertTrue(repeat.replayed)
                assertEquals(body,server.takeRequest(5,TimeUnit.SECONDS)!!.body.readUtf8())

                server.enqueue(receipt(verified=true))
                assertTrue(runCatching {
                    transport.declare("program-1","token")
                }.isFailure)
            }
        } finally {
            directory.deleteRecursively()
        }
    }

    @Test
    fun inventoryCannotConferCutoverAuthority() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val directory = File(context.noBackupFilesDir, "inventory-${UUID.randomUUID()}")
        try {
            MockWebServer().use { server ->
                server.start()
                val transport = V2DeviceDeclarationTransport(
                    createPaideuoApi(server.url("/").toString()),
                    V2InstallationIdentity(directory),
                )
                fun inventory(ready: Boolean) = MockResponse().setResponseCode(200)
                    .addHeader("Content-Type","application/json").setBody("""
                      {
                        "schemaVersion":2,"kind":"v2_provisional_device_inventory",
                        "programId":"program-1","declaredDeviceCount":0,
                        "unreportedDeclaredDeviceCount":0,"unknownReportKeys":[],
                        "devices":[],"ready":$ready,"enrolledDeviceSetVerified":false,
                        "executionEnabled":false,"completionEnabled":false,
                        "offlineSyncAuthority":"unverified"
                      }
                    """.trimIndent())
                server.enqueue(inventory(false))
                assertFalse(transport.inventory("program-1","token").ready)
                server.enqueue(inventory(true))
                assertTrue(runCatching {
                    transport.inventory("program-1","token")
                }.isFailure)
            }
        } finally {
            directory.deleteRecursively()
        }
    }
}
