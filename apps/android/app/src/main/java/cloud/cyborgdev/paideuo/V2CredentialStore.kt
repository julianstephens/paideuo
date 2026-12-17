package cloud.cyborgdev.paideuo

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.security.SecureRandom

internal fun v2CredentialHash(value: String): String =
    MessageDigest.getInstance("SHA-256")
        .digest(value.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it) }

/**
 * 256-bit installation-held bearer secret. Scoped per account and program.
 * It is deliberately not a verified hardware key. Never silently regenerate
 * a corrupt stored secret: that could conceal offline evidence from a former
 * installation identity. Lives in Android's backup-excluded app directory.
 */
internal class V2CredentialStore(private val directory: File) {
    constructor(context: Context) : this(context.applicationContext.noBackupFilesDir)

    private val guard = Any()
    private val random = SecureRandom()
    private val format = Regex("^[0-9a-f]{64}$")

    fun secret(account: ExecutionAccount, programId: String): String =
        synchronized(guard) {
            require(programId.isNotBlank())
            val namespace = "${account.origin}|${account.ownerId}|$programId"
            val file = File(directory, "v2-credential-${v2CredentialHash(namespace).take(32)}")
            if (file.exists()) return@synchronized load(file)
            check(directory.isDirectory || directory.mkdirs())
            val bytes = ByteArray(32)
            random.nextBytes(bytes)
            val generated = bytes.joinToString("") { "%02x".format(it) }
            val pending = File.createTempFile("v2-credential-", ".pending", directory)
            try {
                FileOutputStream(pending).use {
                    it.write(generated.toByteArray(Charsets.UTF_8))
                    it.fd.sync()
                }
                try {
                    Files.move(pending.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE)
                } catch (_: FileAlreadyExistsException) {
                    // Another caller created the credential; use that one.
                }
                check(file.exists()) { "V2 installation credential could not be saved." }
                load(file)
            } finally {
                pending.delete()
            }
        }

    private fun load(file: File): String {
        val value = file.readText(Charsets.UTF_8)
        check(format.matches(value)) {
            "V2 credential is damaged; reconcile device evidence before proceeding."
        }
        return value
    }
}

/** Never forwards possession proof into a V1 execution or offline queue API. */
internal class V2CredentialTransport(
    private val api: PaideuoApi,
    private val identity: V2InstallationIdentity,
    private val credentials: V2CredentialStore,
) {
    suspend fun enroll(
        account: ExecutionAccount,
        programId: String,
        token: String,
    ): V2CredentialObservation {
        val deviceKey = identity.deviceKey()
        val secret = credentials.secret(account, programId)
        val result = api.enrollV2Credential(token, programId, V2CredentialEnrollment(
            deviceKey = deviceKey,
            operationId = "credential:$deviceKey",
            credentialHash = v2CredentialHash(secret),
        ))
        validateV2CredentialObservation(programId, deviceKey, result, expectedObserved = false)
        return result
    }

    suspend fun prove(
        account: ExecutionAccount,
        programId: String,
        token: String,
    ): V2CredentialObservation {
        val deviceKey = identity.deviceKey()
        val result = api.proveV2Credential(token, programId, V2CredentialProof(
            deviceKey = deviceKey,
            credential = credentials.secret(account, programId),
        ))
        validateV2CredentialObservation(programId, deviceKey, result, expectedObserved = true)
        return result
    }
}
