package cloud.cyborgdev.paideuo

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.PATCH
import retrofit2.http.Path
import retrofit2.http.POST
import retrofit2.http.Query

internal val apiJson = Json { ignoreUnknownKeys = true }

@Serializable
data class PasswordCredentials(val identity: String, val password: String)

@Serializable
data class AuthResponse(val token: String, val record: Account)

@Serializable
data class Account(val id: String)

interface PaideuoApi {
    @POST("api/collections/paideuo_users/auth-with-password")
    suspend fun signIn(@Body credentials: PasswordCredentials): AuthResponse

    @POST("api/collections/paideuo_users/auth-refresh")
    suspend fun refresh(@Header("Authorization") token: String): AuthResponse

    @PATCH("api/paideuo/calendar/sessions/{id}/execution")
    suspend fun submitExecution(
        @Header("Authorization") token: String,
        @Path("id") id: String,
        @Body payload: JsonObject,
    ): JsonObject

    @POST("api/paideuo/v1/nutrition/{resource}/{operation}")
    suspend fun nutrition(
        @Header("Authorization") token: String,
        @Path("resource") resource: String,
        @Path("operation") operation: String,
        @Body payload: JsonObject,
    ): JsonObject

    @GET("api/paideuo/calendar")
    suspend fun schedule(
        @Header("Authorization") token: String,
        @Query("start") start: String,
        @Query("end") end: String,
    ): List<JsonObject>
}

fun createPaideuoApi(origin: String): PaideuoApi =
    Retrofit.Builder()
        .baseUrl(origin.trimEnd('/') + "/")
        .client(OkHttpClient.Builder().followRedirects(false).build())
        .addConverterFactory(apiJson.asConverterFactory("application/json".toMediaType()))
        .build()
        .create(PaideuoApi::class.java)
