package cloud.cyborgdev.paideuo

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class TokenStore(context: Context, private val origin: String) {
    private val file = AtomicFile(File(context.noBackupFilesDir, "paideuo-session"))
    private val alias = "paideuo-session-key"

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun key(): SecretKey {
        val saved = keyStore().getKey(alias, null) as? SecretKey
        if (saved != null) return saved
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(
                    alias,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
            generateKey()
        }
    }

    suspend fun read(): String? = withContext(Dispatchers.IO) {
        try {
            val bytes = file.readFully()
            requireCiphertext(bytes)
            Cipher.getInstance("AES/GCM/NoPadding").run {
                init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
                updateAAD(origin.encodeToByteArray())
                doFinal(bytes, 12, bytes.size - 12).decodeToString()
            }
        } catch (_: FileNotFoundException) {
            null
        } catch (_: GeneralSecurityException) {
            file.delete()
            null
        }
    }

    suspend fun save(token: String) = withContext(Dispatchers.IO) {
        val ciphertext = Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.ENCRYPT_MODE, key())
            updateAAD(origin.encodeToByteArray())
            iv + doFinal(token.encodeToByteArray())
        }
        val output = file.startWrite()
        try {
            output.write(ciphertext)
            file.finishWrite(output)
        } catch (error: IOException) {
            file.failWrite(output)
            throw error
        }
    }

    suspend fun clear() = withContext(Dispatchers.IO) { file.delete() }

    private fun requireCiphertext(bytes: ByteArray) {
        if (bytes.size <= 12) throw GeneralSecurityException("Invalid session ciphertext")
    }
}
