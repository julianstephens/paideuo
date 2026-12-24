package cloud.cyborgdev.paideuo

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.io.File
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class V2DownloadAuthorityTest {
    private val account = ExecutionAccount("https://example.test", "owner")
    private val snapshot = apiJson.parseToJsonElement(
        """{"title":"Strength","sessionType":"strength","description":"","notes":"","plannedDurationMin":20,"plannedIntensity":null,"components":[{"key":"press","name":"Press","instructions":"","durationMin":20,"classification":"strength","targets":{"sets":1,"reps":"5"}}]}""",
    ) as JsonObject
    private val published = V2PublishedExecution(
        2, "v2_published_execution", "published", "program", "execution", "staging",
        "logical", "host", "2027-01-06", "UTC", 1, "unverified", false, false,
        listOf(V2PublishedMember("contribution", "member", "track", "rule", 1, 1, snapshot, 0, true)),
    )
    private val binding = V2RuntimeBinding(published, V2PublicationSeal("execution", "a".repeat(64)))

    @Test fun downloadedAuthorityReleasesOnlyUnusedExactBinding() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val directory = File(context.cacheDir, "v2-download-test").apply { mkdirs() }
        val identity = V2InstallationIdentity(directory)
        val deviceKey = identity.deviceKey()
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            MockWebServer().use { server ->
                var downloadCount = 0
                server.dispatcher = object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        val body = apiJson.parseToJsonElement(request.body.readUtf8()).jsonObject
                        val operationId = body["operationId"]!!.jsonPrimitive.content
                        val release = request.path!!.endsWith("/release")
                        if (!release) downloadCount++
                        val sequence = if (release) 2 else if (downloadCount == 1) 1 else 3
                        return MockResponse().setHeader("Content-Type", "application/json").setBody(
                            """{"status":"${if (release) "released" else "downloaded"}","operationId":"$operationId","deviceKey":"$deviceKey","executionId":"execution","publicationVersion":1,"snapshotHash":"${binding.seal.snapshotHash}","sequence":$sequence,"receiptId":"${if (release) "release" else "download"}-receipt","replayed":false}""",
                        )
                    }
                }
                val api = createPaideuoApi(server.url("/").toString())
                val authority = V2DownloadAuthorityRepository(db, api, identity)
                val first = authority.acknowledgeDownload(account, "token", binding)
                assertEquals("downloaded", first.state)
                assertEquals(1L, first.downloadSequence)
                val saved = db.v2DownloadAuthority().latest(
                    account.origin, account.ownerId, "program", deviceKey, "execution",
                )
                assertEquals(first, saved)
                val release = authority.releaseUnused(account, "token", "program", "execution")
                assertEquals("released", release.state)
                assertEquals(2L, release.downloadSequence)
                assertEquals("release-receipt", release.releaseReceiptId)
                assertFalse(authority.acknowledgeForRefresh(account, "token", binding))
                assertEquals(2, server.requestCount)
                val redownloaded = authority.acknowledgeDownload(account, "token", binding)
                assertEquals("downloaded", redownloaded.state)
                assertEquals(3L, redownloaded.downloadSequence)
                assertEquals(null, redownloaded.releaseReceiptId)
            }
        } finally {
            db.close()
        }
    }

    @Test fun cacheReconciliationMovesReleasedAuthorityButPreservesActiveExecution() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        val directory = File(context.cacheDir, "v2-cache-reconciliation-test").apply { mkdirs() }
        try {
            MockWebServer().use { server ->
                val authority = V2DownloadAuthorityRepository(
                    db,
                    createPaideuoApi(server.url("/").toString()),
                    V2InstallationIdentity(directory),
                )
                val deviceKey = V2InstallationIdentity(directory).deviceKey()
                val previous = CachedWorkout(
                    account.origin, account.ownerId, published.plannedLocalDate,
                    v2RuntimeSessionId(published.executionId), 0, "Strength", "planned", 20, 20,
                    "", "", binding.prescriptionJson(), "v2-runtime:program:${binding.seal.snapshotHash}",
                    "UTC", v2BindingJson = apiJson.encodeToString(binding),
                )
                db.workouts().replaceDay(
                    ScheduleDay(account.origin, account.ownerId, previous.date), listOf(previous),
                )
                db.v2DownloadAuthority().insert(V2DownloadAuthorityRecord(
                    account.origin, account.ownerId, "program", deviceKey, "execution", 1,
                    binding.seal.snapshotHash, "download:op", "released", 2, "download-receipt",
                    "release:op", "release-receipt",
                ))
                val revisedBinding = binding.copy(
                    published = published.copy(revision = 2, plannedLocalDate = "2027-01-07"),
                    seal = binding.seal.copy(snapshotHash = "b".repeat(64)),
                )
                val next = previous.copy(
                    date = revisedBinding.published.plannedLocalDate,
                    revision = "v2-runtime:program:${revisedBinding.seal.snapshotHash}",
                    v2BindingJson = apiJson.encodeToString(revisedBinding),
                )
                db.v2DownloadAuthority().insert(V2DownloadAuthorityRecord(
                    account.origin, account.ownerId, "program", deviceKey, "execution", 2,
                    revisedBinding.seal.snapshotHash, "download:new", "downloaded", 3, "new-receipt",
                ))
                val released = authority.reconcileRefresh(
                    account,
                    ScheduleDay(account.origin, account.ownerId, next.date),
                    listOf(next), persist = true,
                )
                assertEquals(listOf(next), released.workouts)
                assertEquals(emptyList<V2CacheConflict>(), released.conflicts)
                assertEquals(emptyList<CachedWorkout>(), db.workouts().readDay(
                    account.origin, account.ownerId, previous.date,
                ))

                db.workouts().deleteV2BySession(account.origin, account.ownerId, next.sessionId)
                db.workouts().replaceDay(
                    ScheduleDay(account.origin, account.ownerId, previous.date), listOf(previous),
                )
                db.executions().insert(WorkoutExecution(
                    "active", account.origin, account.ownerId, previous.sessionId,
                    previous.date, binding.prescriptionJson(), "1", ExecutionState.active,
                    progressJson = apiJson.encodeToString(WorkoutProgress(v2Runtime = binding)),
                ))
                val protected = authority.reconcileRefresh(
                    account,
                    ScheduleDay(account.origin, account.ownerId, next.date),
                    listOf(next),
                )
                assertEquals(emptyList<CachedWorkout>(), protected.workouts)
                assertEquals("local_execution_protected", protected.conflicts.single().code)
                assertEquals(previous.date, protected.conflicts.single().date)
            }
        } finally {
            db.close()
        }
    }

    @Test fun completedCacheCannotBeReopenedOrRemovedBySuccessorRefresh() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            MockWebServer().use { server ->
                val identity = V2InstallationIdentity(File(context.cacheDir, "v2-completed-reconcile").apply { mkdirs() })
                val authority = V2DownloadAuthorityRepository(db, createPaideuoApi(server.url("/").toString()), identity)
                val day = ScheduleDay(account.origin, account.ownerId, published.plannedLocalDate)
                val completed = CachedWorkout(account.origin, account.ownerId, day.date,
                    v2RuntimeSessionId(published.executionId), 0, "Strength", "completed", 20, 20,
                    "", "", binding.prescriptionJson(), "v2-runtime:program:${binding.seal.snapshotHash}", "UTC")
                db.workouts().replaceDay(day, listOf(completed))
                val reopened = authority.reconcileRefresh(account, day, listOf(completed.copy(status = "planned")), persist = true)
                assertEquals(listOf(completed), reopened.workouts)
                assertEquals("local_execution_protected", reopened.conflicts.single().code)
                val omitted = authority.reconcileRefresh(account, day, emptyList(), persist = true)
                assertEquals(listOf(completed), omitted.workouts)
                val otherDay = day.copy(date = "2027-01-07")
                val moved = authority.reconcileRefresh(account, otherDay,
                    listOf(completed.copy(date = otherDay.date, revision = "v2-runtime:program:" + "b".repeat(64))), persist = true)
                assertTrue(moved.workouts.isEmpty())
                assertEquals(listOf(completed), db.workouts().readDay(account.origin, account.ownerId, day.date))
            }
        } finally { db.close() }
    }

    @Test fun localExecutionBlocksReleaseBeforeNetwork() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val directory = File(context.cacheDir, "v2-download-active-test").apply { mkdirs() }
        val identity = V2InstallationIdentity(directory)
        val deviceKey = identity.deviceKey()
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            db.v2DownloadAuthority().insert(V2DownloadAuthorityRecord(
                account.origin, account.ownerId, "program", deviceKey, "execution", 1,
                binding.seal.snapshotHash, "download:op", "downloaded", 1, "download-receipt",
            ))
            db.executions().insert(WorkoutExecution(
                "local", account.origin, account.ownerId, v2RuntimeSessionId("execution"),
                "2027-01-06", binding.prescriptionJson(), "1", ExecutionState.active,
                progressJson = apiJson.encodeToString(WorkoutProgress(v2Runtime = binding)),
            ))
            MockWebServer().use { server ->
                val authority = V2DownloadAuthorityRepository(
                    db, createPaideuoApi(server.url("/").toString()), identity,
                )
                assertThrows(IllegalStateException::class.java) {
                    runBlocking { authority.releaseUnused(account, "token", "program", "execution") }
                }
                assertEquals(0, server.requestCount)
            }
        } finally {
            db.close()
        }
    }
    @Test fun uncertainReleaseRevokesOfflineStartAndRetriesTheSameOperation() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val identity = V2InstallationIdentity(File(context.cacheDir, "v2-release-recovery").apply { mkdirs() })
        val db = Room.inMemoryDatabaseBuilder(context, ScheduleDatabase::class.java).build()
        try {
            MockWebServer().use { server ->
                val releaseIds = mutableListOf<String>()
                server.dispatcher = object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        val body = apiJson.parseToJsonElement(request.body.readUtf8()).jsonObject
                        val op = body["operationId"]!!.jsonPrimitive.content
                        val release = request.path!!.endsWith("/release")
                        if (release) {
                            releaseIds += op
                            if (releaseIds.size == 1) return MockResponse().setResponseCode(503)
                        }
                        return MockResponse().setHeader("Content-Type", "application/json").setBody(
                            """{"status":"${if (release) "released" else "downloaded"}","operationId":"$op","deviceKey":"${identity.deviceKey()}","executionId":"execution","publicationVersion":1,"snapshotHash":"${binding.seal.snapshotHash}","sequence":${if (release) 2 else 1},"receiptId":"${if (release) "release" else "download"}-receipt","replayed":${releaseIds.size > 1}}""",
                        )
                    }
                }
                val authority = V2DownloadAuthorityRepository(db, createPaideuoApi(server.url("/").toString()), identity)
                assertThrows(IllegalStateException::class.java) {
                    runBlocking { authority.withStartAuthority(account, binding) { throw AssertionError("must not start") } }
                }
                authority.acknowledgeDownload(account, "token", binding)
                assertTrue(authority.withStartAuthority(account, binding) { true })
                val day = ScheduleDay(account.origin, account.ownerId, published.plannedLocalDate)
                val workout = CachedWorkout(account.origin, account.ownerId, day.date,
                    v2RuntimeSessionId("execution"), 0, "Strength", "planned", 20, 20, "", "",
                    binding.prescriptionJson(), "v2-runtime:program:${binding.seal.snapshotHash}", "UTC",
                    v2BindingJson = apiJson.encodeToString(binding))
                db.workouts().replaceDay(day, listOf(workout))
                assertThrows(retrofit2.HttpException::class.java) {
                    runBlocking { authority.releaseUnused(account, "token", "program", "execution") }
                }
                assertEquals("release-pending", authority.accountRecords(account).single().state)
                assertNull(db.workouts().readDay(account.origin, account.ownerId, day.date).single().v2BindingJson)
                assertThrows(IllegalStateException::class.java) {
                    runBlocking { authority.withStartAuthority(account, binding) { throw AssertionError("must not start") } }
                }
                assertFalse(authority.acknowledgeForRefresh(account, "token", binding))
                authority.retryPendingReleases(account, "token")
                assertEquals("released", authority.accountRecords(account).single().state)
                assertEquals(2, releaseIds.size)
                assertEquals(releaseIds.first(), releaseIds.last())
                assertFalse(authority.acknowledgeForRefresh(account, "token", binding))
                assertEquals(3, server.requestCount)
            }
        } finally {
            db.close()
        }
    }

}

