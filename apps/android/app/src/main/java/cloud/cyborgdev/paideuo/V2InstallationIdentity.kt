package cloud.cyborgdev.paideuo

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

/**
 * A stable, installation-local correlation key, NOT a verified hardware identity.
 *
 * Lives in noBackupFilesDir: app upgrades and process restarts preserve it,
 * whereas uninstall/reinstall must declare a new key. The old installation
 * remains an unresolved device until the user explicitly reconciles it.
 *
 * Never regenerate a corrupt existing key; silently changing identity would
 * hide previously reported offline attempts.
 */
internal class V2InstallationIdentity(private val directory: File) {
    constructor(context: Context) : this(context.applicationContext.noBackupFilesDir)

    companion object {
        private const val FILE_NAME = "v2-installation-key"
        private val lock = Any()
        private val format = Regex("^android:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
    }

    // Diagnostics must not create an identity after reinstall or loss.
    fun existingDeviceKey(): String? = synchronized(lock) {
        val saved = File(directory, FILE_NAME)
        if (saved.exists()) read(saved) else null
    }

    fun deviceKey(): String = synchronized(lock) {
        val saved = File(directory, FILE_NAME)
        if (saved.exists()) return@synchronized read(saved)
        check(directory.isDirectory || directory.mkdirs()) {
            "Cannot create installation identity directory."
        }
        val generated = "android:${UUID.randomUUID()}"
        val temp = File.createTempFile("v2-device-", ".pending", directory)
        try {
            FileOutputStream(temp).use { output ->
                output.write(generated.toByteArray(Charsets.UTF_8))
                output.fd.sync()
            }
            try {
                Files.move(temp.toPath(), saved.toPath(), StandardCopyOption.ATOMIC_MOVE)
            } catch (_: FileAlreadyExistsException) {
                // Another writer won: never overwrite the existing identity.
            }
            check(saved.exists()) { "Installation identity could not be saved." }
            read(saved)
        } finally {
            temp.delete()
        }
    }

    private fun read(file: File): String {
        val value = file.readText(Charsets.UTF_8)
        check(format.matches(value)) {
            "Installation identity is damaged; offline records require reconciliation."
        }
        return value
    }
}

