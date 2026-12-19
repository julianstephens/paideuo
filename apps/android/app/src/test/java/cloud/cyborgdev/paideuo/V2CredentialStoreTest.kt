package cloud.cyborgdev.paideuo

import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class V2CredentialStoreTest {
    private val account = ExecutionAccount("https://paideuo.example", "owner-a")

    private fun dir() = File(
        System.getProperty("java.io.tmpdir"), "paideuo-v2-secret-${UUID.randomUUID()}",
    ).also { check(it.mkdirs()) }

    @Test fun secretPersistsAcrossStoreInstancesAndIsolatedByAccountAndProgram() {
        val directory = dir()
        try {
            val store = V2CredentialStore(directory)
            val first = store.secret(account, "program-a")
            assertTrue(first.matches(Regex("^[0-9a-f]{64}$")))
            assertEquals(first, V2CredentialStore(directory).secret(account, "program-a"))
            assertNotEquals(first, store.secret(account, "program-b"))
            assertNotEquals(first, store.secret(
                ExecutionAccount(account.origin, "owner-b"), "program-a"))
            assertEquals(64, v2CredentialHash(first).length)
            assertNotEquals(first, v2CredentialHash(first))
        } finally {
            directory.deleteRecursively()
        }
    }

    @Test fun damagedCredentialMustNotBeRegenerated() {
        val directory = dir()
        try {
            val store = V2CredentialStore(directory)
            store.secret(account, "program-a")
            directory.listFiles()!!.single().writeText("corrupt")
            assertThrows(IllegalStateException::class.java) {
                V2CredentialStore(directory).secret(account, "program-a")
            }
        } finally {
            directory.deleteRecursively()
        }
    }

    @Test fun proofTransportCannotGrantExecutionAndDoesNotLeakSecretViaEnrollment() =
        runBlocking {
            val directory = dir()
            try {
                val identity = V2InstallationIdentity(directory)
                val store = V2CredentialStore(directory)
                val deviceKey = identity.deviceKey()
                val secret = store.secret(account, "program-a")
                val receipt = { observed: Boolean ->
                    """
                      {"schemaVersion":2,
                       "kind":"v2_installation_credential_observation",
                       "programId":"program-a","deviceKey":"$deviceKey",
                       "credentialObserved":$observed,"replayed":false,
                       "installationVerified":false,"enrolledDeviceSetVerified":false,
                       "canExecute":false,"executionEnabled":false,
                       "completionEnabled":false,"offlineSyncAuthority":"unverified"}
                    """.trimIndent()
                }
                MockWebServer().use { server ->
                    server.start()
                    server.enqueue(MockResponse().setResponseCode(201)
                        .addHeader("Content-Type", "application/json")
                        .setBody(receipt(false)))
                    server.enqueue(MockResponse().setResponseCode(200)
                        .addHeader("Content-Type", "application/json")
                        .setBody(receipt(true)))
                    val transport = V2CredentialTransport(
                        createPaideuoApi(server.url("/").toString()), identity, store)
                    val registered = transport.enroll(account, "program-a", "token")
                    assertFalse(registered.credentialObserved)
                    val first = server.takeRequest(5, TimeUnit.SECONDS)!!
                    assertTrue(first.path!!.endsWith("/program-a/v2/devices/credentials/enroll"))
                    val enrollmentBody = first.body.readUtf8()
                    assertFalse(enrollmentBody.contains(secret))
                    assertEquals(apiJson.parseToJsonElement("""
                        {"schemaVersion":2,"kind":"v2_installation_credential_enrollment",
                         "deviceKey":"$deviceKey","operationId":"credential:$deviceKey",
                         "credentialHash":"${v2CredentialHash(secret)}"}
                    """.trimIndent()), apiJson.parseToJsonElement(enrollmentBody))
                    assertEquals("token", first.getHeader("Authorization"))
                    val observed = transport.prove(account, "program-a", "token")
                    assertTrue(observed.credentialObserved)
                    assertFalse(observed.canExecute)
                    val second = server.takeRequest(5, TimeUnit.SECONDS)!!
                    assertTrue(second.path!!.endsWith("/program-a/v2/devices/credentials/prove"))
                    assertEquals("POST", first.method)
                    assertEquals("POST", second.method)
                    assertEquals("token", second.getHeader("Authorization"))
                    assertEquals(apiJson.parseToJsonElement("""
                        {"schemaVersion":2,"kind":"v2_installation_credential_proof",
                         "deviceKey":"$deviceKey","credential":"$secret"}
                    """.trimIndent()), apiJson.parseToJsonElement(second.body.readUtf8()))
                    assertEquals(2, server.requestCount)
                }
            } finally {
                directory.deleteRecursively()
            }
        }

    @Test fun forgedExecutionAuthorityInProofResponseIsRejected() {
        assertThrows(IllegalArgumentException::class.java) {
            validateV2CredentialObservation("program-a", "device-a", V2CredentialObservation(
                schemaVersion = 2,
                kind = "v2_installation_credential_observation",
                programId = "program-a", deviceKey = "device-a",
                credentialObserved = true, replayed = false,
                installationVerified = false, enrolledDeviceSetVerified = false,
                canExecute = true, executionEnabled = false,
                completionEnabled = false, offlineSyncAuthority = "unverified",
            ), expectedObserved = true)
        }
    }
}
