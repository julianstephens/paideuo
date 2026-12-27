package cloud.cyborgdev.paideuo

import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import java.io.IOException
import kotlinx.serialization.SerializationException
import retrofit2.HttpException

/** States have distinct guarantees: local durability is not server confirmation. */
internal enum class WriteState { Saving, Pending, Confirmed, Rejected }

internal class LocalWriteFailure(cause: Throwable) : IllegalStateException(
    "Could not save locally. Nothing was sent to Paideuo.", cause,
)

internal fun classifyWriteFailure(error: Exception): WriteState = when (error) {
    is HttpException -> when (error.code()) {
        400, 404, 409, 422 -> WriteState.Rejected
        else -> WriteState.Pending // Includes auth expiry, rate limits and 5xx; preserve payload.
    }
    is IOException, is SerializationException -> WriteState.Pending
    else -> WriteState.Pending // An ambiguous response must never discard the queued write.
}

internal fun writeStateMessage(state: WriteState): String = when (state) {
    WriteState.Saving -> "Saving to Paideuo…"
    WriteState.Pending -> "Saved on this device. Not yet confirmed by Paideuo; retry to sync."
    WriteState.Confirmed -> "Saved to Paideuo."
    WriteState.Rejected -> "Paideuo rejected the saved change. Review and correct it before saving again."
}

@Entity(primaryKeys = ["origin", "ownerId", "kind", "key"])
internal data class PendingLogWrite(
    val origin: String,
    val ownerId: String,
    val kind: String,
    val key: String,
    val payload: String,
    val createdAtMs: Long,
    val state: String = WriteState.Pending.name,
    val error: String? = null,
)

@Dao
internal interface LogWriteDao {
    @Query("SELECT * FROM PendingLogWrite WHERE origin = :origin AND ownerId = :owner AND kind = :kind AND key = :key")
    suspend fun read(origin: String, owner: String, kind: String, key: String): PendingLogWrite?

    @Query("SELECT * FROM PendingLogWrite WHERE origin = :origin AND ownerId = :owner AND kind = :kind ORDER BY createdAtMs")
    suspend fun records(origin: String, owner: String, kind: String): List<PendingLogWrite>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun put(write: PendingLogWrite)

    @Query("UPDATE PendingLogWrite SET state = :state, error = :error WHERE origin = :origin AND ownerId = :owner AND kind = :kind AND key = :key")
    suspend fun update(origin: String, owner: String, kind: String, key: String, state: String, error: String?)

    @Query("DELETE FROM PendingLogWrite WHERE origin = :origin AND ownerId = :owner AND kind = :kind AND key = :key")
    suspend fun remove(origin: String, owner: String, kind: String, key: String)

    @Query("SELECT * FROM PendingLogWrite WHERE origin = :origin AND ownerId = :owner AND kind = 'performance' ORDER BY createdAtMs")
    suspend fun measurements(origin: String, owner: String): List<PendingLogWrite>
}

internal class LogWriteJournal(private val dao: LogWriteDao, private val origin: String) {
    suspend fun read(owner: String, kind: String, key: String) = dao.read(origin, owner, kind, key)
    suspend fun measurements(owner: String) = dao.measurements(origin, owner)

    suspend fun stage(owner: String, kind: String, key: String, payload: String): PendingLogWrite {
        val existing = read(owner, kind, key)
        require(existing == null || existing.payload == payload) {
            "An unsynced save already exists. Retry it before replacing the values."
        }
        val record = existing ?: PendingLogWrite(origin, owner, kind, key, payload, System.currentTimeMillis())
        if (existing == null) {
            try {
                dao.put(record)
            } catch (failure: Exception) {
                throw LocalWriteFailure(failure)
            }
        }
        return record
    }

    suspend fun failure(record: PendingLogWrite, state: WriteState, detail: String?) =
        dao.update(record.origin, record.ownerId, record.kind, record.key, state.name, detail)

    suspend fun acknowledged(record: PendingLogWrite) =
        dao.remove(record.origin, record.ownerId, record.kind, record.key)

    suspend fun discard(record: PendingLogWrite) = acknowledged(record)
}

val SCHEDULE_MIGRATION_7_8 = object : Migration(7, 8) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS PendingLogWrite (
                origin TEXT NOT NULL, ownerId TEXT NOT NULL, kind TEXT NOT NULL,
                key TEXT NOT NULL, payload TEXT NOT NULL, createdAtMs INTEGER NOT NULL,
                state TEXT NOT NULL, error TEXT,
                PRIMARY KEY (origin, ownerId, kind, key)
            )
        """.trimIndent())
    }
}
