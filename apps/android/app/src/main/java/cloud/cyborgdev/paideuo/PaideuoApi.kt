package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.CheckInPreferences
import cloud.cyborgdev.paideuo.contracts.models.V2DownloadReceipt
import cloud.cyborgdev.paideuo.contracts.models.V2DownloadReleaseReceipt
import cloud.cyborgdev.paideuo.contracts.models.V2DownloadReleaseRequest
import cloud.cyborgdev.paideuo.contracts.models.V2DownloadRequest
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.HttpException
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.PATCH
import retrofit2.http.Path
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Query

internal val apiJson = Json { ignoreUnknownKeys = true }

@Serializable
data class PasswordCredentials(val identity: String, val password: String)

@Serializable
data class AuthResponse(val token: String, val record: Account)

@Serializable
data class Account(val id: String)

interface PaideuoApi {
    // Debug rehearsal only. Server independently scopes the isolated candidate.
    @GET("api/paideuo/programs/{programId}/v2/completion-rehearsal/plan")
    suspend fun v2CompletionRehearsalPlan(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
    ): V2PublishedExecutionEnvelope

    @POST("api/paideuo/programs/{programId}/v2/completion-rehearsal/executions/{executionId}")
    suspend fun v2SubmitRehearsalCompletion(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
        @Path("executionId") executionId: String,
        @Body attempt: V2CompletionAttempt,
    ): V2CompletionAck

    @POST("api/paideuo/programs/{programId}/v2/completion-rehearsal/receipt-parity")
    suspend fun v2RehearsalReceiptParity(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
        @Body request: V2ReceiptParityRequest,
    ): V2ReceiptParityPreview

    @POST("api/paideuo/programs/{programId}/v2/receipt-parity/preview")
    suspend fun v2ReceiptParity(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
        @Body request: V2ReceiptParityRequest,
    ): V2ReceiptParityPreview

    @GET("api/paideuo/v2/devices/account-inventory")
    suspend fun v2AccountDeviceInventory(
        @Header("Authorization") token: String,
    ): V2AccountDeviceInventory

    // Credential possession is observational, not physical-device attestation.
    @POST("api/paideuo/programs/{programId}/v2/devices/credentials/enroll")
    suspend fun enrollV2Credential(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
        @Body payload: V2CredentialEnrollment,
    ): V2CredentialObservation

    @POST("api/paideuo/programs/{programId}/v2/devices/credentials/prove")
    suspend fun proveV2Credential(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
        @Body payload: V2CredentialProof,
    ): V2CredentialObservation

    // Audited V2 draft plan only; never populate the V1 execution schedule cache.
    @GET("api/paideuo/programs/{programId}/v2/interchange/revision-state")
    suspend fun v2DraftPlanState(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
    ): JsonObject

    // One provisional inventory and reconciliation view from a single read.
    @GET("api/paideuo/programs/{programId}/v2/devices/reconciliation/snapshot")
    suspend fun v2ReconciliationSnapshot(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
    ): V2ReconciliationSnapshot

    // Reconciliation diagnostics cannot prove complete enrollment or enable V2.
    @GET("api/paideuo/programs/{programId}/v2/devices/reconciliation")
    suspend fun v2DeviceReconciliation(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
    ): V2DeviceReconciliationDiagnostics

    // Self-declared V2 installation keys are informational, never executable.
    @POST("api/paideuo/programs/{programId}/v2/devices/declare")
    suspend fun declareV2Device(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
        @Body declaration: V2DeviceDeclaration,
    ): V2DeviceDeclarationReceipt

    @GET("api/paideuo/programs/{programId}/v2/devices/declared")
    suspend fun v2DeclaredDevices(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
    ): V2ProvisionalDeviceInventory

    // V2 device observations only. Neither endpoint enables completion or workout execution.
    @GET("api/paideuo/programs/{programId}/v2/device-sync/preflight")
    suspend fun v2DeviceCutoverPreflight(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
    ): V2DeviceCutoverPreflight

    @POST("api/paideuo/programs/{programId}/v2/device-sync/observations")
    suspend fun submitV2DeviceQueueObservation(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
        @Body observation: V2DeviceQueueObservation,
    ): V2DeviceQueueReceipt

    @GET("api/paideuo/v2/training-context")
    suspend fun v2TrainingContext(
        @Header("Authorization") token: String,
        @Query("date") date: String,
    ): V2TrainingContext

    @GET("api/paideuo/v2/published-programs")
    suspend fun v2PublishedPrograms(
        @Header("Authorization") token: String,
    ): V2PublishedProgramIndex

    @GET("api/paideuo/programs/{programId}/v2/runtime")
    suspend fun v2RuntimeAccess(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
    ): V2RuntimeAccess

    @POST("api/paideuo/programs/{programId}/v2/download-authority/download")
    suspend fun v2RecordDownload(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
        @Body request: V2DownloadRequest,
    ): V2DownloadReceipt

    @POST("api/paideuo/programs/{programId}/v2/download-authority/release")
    suspend fun v2ReleaseDownload(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
        @Body request: V2DownloadReleaseRequest,
    ): V2DownloadReleaseReceipt

    @POST("api/paideuo/programs/{programId}/v2/executions/{executionId}/completion")
    suspend fun v2SubmitCompletion(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
        @Path("executionId") executionId: String,
        @Body attempt: V2CompletionAttempt,
    ): V2CompletionAck

    // Published programming only: never feed this into the V1 execution cache.
    @GET("api/paideuo/programs/{programId}/v2/published-executions")
    suspend fun v2PublishedExecutions(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
    ): V2PublishedExecutionEnvelope

    // Read-only V2 staging. These records have no executable sessionId.
    @GET("api/paideuo/programs/{programId}/v2/execution-staging")
    suspend fun v2ExecutionStaging(
        @Header("Authorization") token: String,
        @Path("programId") programId: String,
    ): V2StagingEnvelope

    @POST("api/collections/paideuo_users/auth-with-password")
    suspend fun signIn(@Body credentials: PasswordCredentials): AuthResponse

    @POST("api/collections/paideuo_users/auth-refresh")
    suspend fun refresh(@Header("Authorization") token: String): AuthResponse

    @GET("api/paideuo/exercises/{id}")
    suspend fun exerciseDefinition(@Header("Authorization") token: String, @Path("id") id: String): JsonObject

    @GET("api/paideuo/exercises/{id}/history")
    suspend fun exerciseLoadHistory(
        @Header("Authorization") token: String,
        @Path("id") id: String,
        @Query("limit") limit: Int = 8,
    ): JsonObject

    @GET("api/paideuo/calendar/strength-load-history")
    suspend fun latestStrengthLoad(
        @Header("Authorization") token: String,
        @Query("exercise") exercise: String,
        @Query("exerciseId") exerciseId: String?,
        @Query("before") before: String,
        @Query("excludeSession") excludeSession: String,
    ): JsonObject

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

    @GET("api/paideuo/check-ins")
    suspend fun checkIns(
        @Header("Authorization") token: String,
        @Query("start") start: String,
        @Query("end") end: String,
    ): List<JsonObject>

    @GET("api/paideuo/check-in-preferences")
    suspend fun checkInPreferences(@Header("Authorization") token: String): CheckInPreferences

    @GET("api/paideuo/v1/google-health/recovery")
    suspend fun checkInGoogleHealth(
        @Header("Authorization") token: String,
        @Query("start") start: String,
        @Query("end") end: String,
    ): JsonObject

    @PUT("api/paideuo/check-ins/{date}")
    suspend fun saveCheckIn(
        @Header("Authorization") token: String,
        @Path("date") date: String,
        @Body fields: JsonObject,
    ): JsonObject

    @GET("api/paideuo/v1/performance-measurements/definitions")
    suspend fun performanceDefinitions(@Header("Authorization") token: String): PerformanceCatalog

    @GET("api/paideuo/v1/performance-measurements/records")
    suspend fun performanceRecords(
        @Header("Authorization") token: String,
        @Query("definitionId") definitionId: String,
        @Query("end") end: String?,
        @Query("cursor") cursor: String?,
        @Query("limit") limit: Int,
    ): PerformanceRecords

    @POST("api/paideuo/v1/performance-measurements/records")
    suspend fun savePerformanceRecord(
        @Header("Authorization") token: String,
        @Body record: PerformanceWrite,
    ): PerformanceRecord

    @GET("api/paideuo/v1/google-health/workouts/{id}/recording")
    suspend fun heartRateRecording(@Header("Authorization") token: String, @Path("id") id: String): JsonObject

    @GET("api/paideuo/v1/google-health/workouts/{id}/component-ranges")
    suspend fun componentRanges(@Header("Authorization") token: String, @Path("id") id: String): JsonObject

    @PATCH("api/paideuo/v1/google-health/workouts/{id}/component-ranges")
    suspend fun saveComponentRanges(
        @Header("Authorization") token: String, @Path("id") id: String, @Body body: JsonObject,
    ): JsonObject

    @GET("api/paideuo/v1/google-health/workouts/{id}/check")
    suspend fun heartRateCheck(
        @Header("Authorization") token: String,
        @Path("id") sessionId: String,
    ): JsonObject

    @POST("api/paideuo/v1/google-health/workouts/{id}/check")
    suspend fun syncHeartRate(
        @Header("Authorization") token: String,
        @Path("id") sessionId: String,
    ): JsonObject

    @GET("api/paideuo/v1/health-connect/workouts/{id}/window")
    suspend fun healthConnectWindow(
        @Header("Authorization") token: String,
        @Path("id") sessionId: String,
    ): JsonObject

    @POST("api/paideuo/v1/health-connect/workouts/{id}/recording")
    suspend fun importHealthConnectRecording(
        @Header("Authorization") token: String,
        @Path("id") sessionId: String,
        @Body payload: JsonObject,
    ): JsonObject

    @GET("api/paideuo/calendar/overview")
    suspend fun scheduleOverview(
        @Header("Authorization") token: String,
        @Query("start") start: String,
        @Query("end") end: String,
    ): ScheduleOverviewResponse

    @GET("api/paideuo/calendar/recovery/logs")
    suspend fun recoveryLogs(
        @Header("Authorization") token: String,
        @Query("start") start: String,
        @Query("end") end: String,
    ): RecoveryLogRange

    @GET("api/paideuo/calendar/recovery/{occurrenceKey}/logs")
    suspend fun recoveryLog(
        @Header("Authorization") token: String,
        @Path("occurrenceKey") occurrenceKey: String,
    ): RecoveryLogHistory

    @POST("api/paideuo/calendar/recovery/logs")
    suspend fun saveRecoveryLog(
        @Header("Authorization") token: String,
        @Body request: RecoveryLogRequest,
    ): RecoveryLogReceipt

    @GET("api/paideuo/calendar/recovery/{occurrenceKey}")
    suspend fun scheduleRecovery(
        @Header("Authorization") token: String,
        @Path("occurrenceKey") occurrenceKey: String,
        @Query("date") date: String,
        @Query("snapshotHash") snapshotHash: String,
    ): RecoverySnapshot

    @GET("api/paideuo/calendar/sessions/{id}")
    suspend fun scheduleSession(
        @Header("Authorization") token: String,
        @Path("id") id: String,
        @Query("date") date: String,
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

internal fun HttpException.paideuoMessage(): String? = runCatching {
    response()?.errorBody()?.string()?.let { apiJson.decodeFromString<JsonObject>(it).string("message") }
}.getOrNull()?.takeIf(String::isNotBlank)




