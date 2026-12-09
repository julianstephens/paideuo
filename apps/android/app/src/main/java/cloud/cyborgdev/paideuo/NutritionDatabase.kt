package cloud.cyborgdev.paideuo

import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.Query
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import kotlinx.coroutines.flow.Flow

@Entity(primaryKeys = ["origin", "ownerId", "operationId"])
internal data class PendingNutritionWrite(
    val origin: String,
    val ownerId: String,
    val operationId: String,
    val kind: String,
    val action: String,
    val entryId: String?,
    val payload: String,
    val draft: String,
    val date: String,
    val createdAtMs: Long,
    val error: String? = null,
    val rejected: Boolean = false,
    val acknowledged: Boolean = false,
)

@Entity(primaryKeys = ["origin", "ownerId", "foodId"])
internal data class RecentMealFood(
    val origin: String,
    val ownerId: String,
    val foodId: String,
    val usedAtMs: Long,
)

@Dao
internal interface NutritionDao {
    @Query("SELECT * FROM PendingNutritionWrite WHERE origin = :origin AND ownerId = :owner AND acknowledged = 0 ORDER BY createdAtMs, operationId")
    fun pending(origin: String, owner: String): Flow<List<PendingNutritionWrite>>

    @Query("SELECT * FROM PendingNutritionWrite WHERE origin = :origin AND ownerId = :owner AND operationId = :id")
    suspend fun read(origin: String, owner: String, id: String): PendingNutritionWrite?

    @Query("SELECT COUNT(*) FROM PendingNutritionWrite WHERE origin = :origin AND ownerId = :owner AND kind = :kind AND entryId = :entryId AND acknowledged = 0")
    suspend fun pendingEdits(origin: String, owner: String, kind: String, entryId: String): Int

    @Insert
    suspend fun insert(write: PendingNutritionWrite)

    @Query("UPDATE PendingNutritionWrite SET error = :message, rejected = :rejected WHERE origin = :origin AND ownerId = :owner AND operationId = :id")
    suspend fun failure(origin: String, owner: String, id: String, message: String, rejected: Boolean)

    @Query("DELETE FROM PendingNutritionWrite WHERE origin = :origin AND ownerId = :owner AND operationId = :id")
    suspend fun delete(origin: String, owner: String, id: String)

    @Query("UPDATE PendingNutritionWrite SET acknowledged = 1, error = NULL WHERE origin = :origin AND ownerId = :owner AND operationId = :id")
    suspend fun acknowledge(origin: String, owner: String, id: String)

    @Query("""
        DELETE FROM PendingNutritionWrite WHERE origin = :origin AND ownerId = :owner AND acknowledged = 1 AND operationId NOT IN (
            SELECT operationId FROM PendingNutritionWrite WHERE origin = :origin AND ownerId = :owner AND acknowledged = 1
            ORDER BY createdAtMs DESC, operationId LIMIT 100
        )
    """)
    suspend fun trimAcknowledged(origin: String, owner: String)

    @Insert(onConflict = androidx.room.OnConflictStrategy.REPLACE)
    suspend fun rememberFood(food: RecentMealFood)

    @Query("SELECT foodId FROM RecentMealFood WHERE origin = :origin AND ownerId = :owner ORDER BY usedAtMs DESC, foodId LIMIT 8")
    suspend fun recentFoods(origin: String, owner: String): List<String>

    @Query("""
        DELETE FROM RecentMealFood WHERE origin = :origin AND ownerId = :owner AND foodId NOT IN
        (SELECT foodId FROM RecentMealFood WHERE origin = :origin AND ownerId = :owner ORDER BY usedAtMs DESC, foodId LIMIT 8)
    """)
    suspend fun trimRecent(origin: String, owner: String)
}

val SCHEDULE_MIGRATION_6_7 = object : Migration(6, 7) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("""
            CREATE TABLE PendingNutritionWrite (
                origin TEXT NOT NULL, ownerId TEXT NOT NULL, operationId TEXT NOT NULL,
                kind TEXT NOT NULL, action TEXT NOT NULL, entryId TEXT, payload TEXT NOT NULL,
                draft TEXT NOT NULL, date TEXT NOT NULL, createdAtMs INTEGER NOT NULL,
                error TEXT, rejected INTEGER NOT NULL, acknowledged INTEGER NOT NULL, PRIMARY KEY (origin, ownerId, operationId)
            )
        """.trimIndent())
        db.execSQL("""
            CREATE TABLE RecentMealFood (
                origin TEXT NOT NULL, ownerId TEXT NOT NULL, foodId TEXT NOT NULL,
                usedAtMs INTEGER NOT NULL, PRIMARY KEY (origin, ownerId, foodId)
            )
        """.trimIndent())
    }
}
