package cloud.cyborgdev.paideuo

import java.nio.file.Files
import java.nio.file.Paths
import java.nio.file.StandardOpenOption
import java.security.MessageDigest
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assume.assumeTrue
import org.junit.Test

@Serializable
private data class CandidateReviewMember(
    val componentKey: String,
    val title: String,
    val activity: String,
    val recoveryAssignment: String?,
)

@Serializable
private data class CandidateReviewItem(val executionId: String, val members: List<CandidateReviewMember>)

@Serializable
private data class CandidateFixture(
    val schemaVersion: Int,
    val kind: String,
    val programId: String,
    val reviewedRuntimeParityHash: String,
    val reviewedJsonCueParityHash: String,
    val migrationPublicationHash: String,
    val backendEnvelopeHash: String,
    val webProjectionHash: String,
    val expectedPublishedCount: Int,
    val expectedComponentCount: Int,
    val excludedLegacyIdentityCount: Int,
    val expectedReview: List<CandidateReviewItem>,
    val envelope: JsonObject,
)

@Serializable
private data class CandidateAndroidReport(
    val schemaVersion: Int = 1,
    val kind: String = "pmv2_android_candidate_read_model_parity",
    val programId: String,
    val fixtureHash: String,
    val reviewedRuntimeParityHash: String,
    val reviewedJsonCueParityHash: String,
    val migrationPublicationHash: String,
    val backendEnvelopeHash: String,
    val webProjectionHash: String,
    val androidReviewHash: String,
    val publishedExecutionCount: Int,
    val projectedComponentCount: Int,
    val excludedLegacyIdentityCount: Int,
    val androidReadModelVerified: Boolean = true,
    val androidDeviceRuntimeVerified: Boolean = false,
    val androidOfflineEvidenceVerified: Boolean = false,
    val importable: Boolean = false,
    val executionEnabled: Boolean = false,
    val completionEnabled: Boolean = false,
    val offlineSyncAuthority: String = "unverified",
    val parityVerified: Boolean = false,
    val productionCutoverAllowed: Boolean = false,
)

private fun sha256(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 0xff) }

private fun checkCandidate(bytes: ByteArray, expectedHash: String): CandidateAndroidReport {
    val hashFormat = Regex("^[a-f0-9]{64}$")
    require(hashFormat.matches(expectedHash) && sha256(bytes) == expectedHash)
    val fixture = apiJson.decodeFromString<CandidateFixture>(bytes.decodeToString())
    require(fixture.schemaVersion == 1 && fixture.kind == "pmv2_private_android_read_model_fixture")
    require(listOf(fixture.reviewedRuntimeParityHash, fixture.reviewedJsonCueParityHash,
        fixture.migrationPublicationHash, fixture.backendEnvelopeHash, fixture.webProjectionHash).all(hashFormat::matches))
    require(fixture.expectedPublishedCount > 0 && fixture.expectedComponentCount >= 0 &&
        fixture.excludedLegacyIdentityCount >= 0)

    // Exercise the same JSON decoder, model and read-only review function
    // used by PlannerViewModel. JSON-object equality checks the ENTIRE sealed
    // envelope, not just counts or selected keys; unknown fields cannot vanish.
    val envelope = apiJson.decodeFromJsonElement<V2PublishedExecutionEnvelope>(fixture.envelope)
    require(apiJson.encodeToJsonElement(envelope) == fixture.envelope)
    val review = inspectV2PublishedPlan(fixture.programId, envelope, emptyList())
    require(review.conflictingAttemptCount == 0 && review.items.size == fixture.expectedPublishedCount)
    require(review.items == envelope.items.sortedWith(compareBy({ it.plannedLocalDate }, { it.logicalKey })))
    val componentCount = review.items.sumOf { item ->
        item.members.sumOf { member ->
            (member.prescriptionSnapshot["components"] as? JsonArray)?.size
                ?: error("Missing dated component inventory")
        }
    }
    require(componentCount == fixture.expectedComponentCount)

    val actual = review.items.map { item ->
        CandidateReviewItem(item.executionId, item.members.sortedBy { it.order }.map { member ->
            val activity = when (member.reviewActivity()) {
                "Training" -> "workout"
                "Rest" -> "rest"
                "Recovery" -> "recovery"
                null -> "unclassified"
                else -> error("Unknown Android activity")
            }
            val recovery = when (member.reviewRecoveryAssignment()) {
                "Reusable recovery assignment" -> "reusable"
                "One-off recovery assignment" -> "one_off"
                null -> null
                else -> error("Unknown Android recovery assignment")
            }
            CandidateReviewMember(member.componentKey, member.reviewTitle(), activity, recovery)
        })
    }
    require(actual == fixture.expectedReview && actual.all { item -> item.members.all { it.activity == "workout" } })
    return CandidateAndroidReport(
        programId = fixture.programId, fixtureHash = expectedHash,
        reviewedRuntimeParityHash = fixture.reviewedRuntimeParityHash,
        reviewedJsonCueParityHash = fixture.reviewedJsonCueParityHash,
        migrationPublicationHash = fixture.migrationPublicationHash,
        backendEnvelopeHash = fixture.backendEnvelopeHash, webProjectionHash = fixture.webProjectionHash,
        androidReviewHash = sha256(apiJson.encodeToString(actual).encodeToByteArray()),
        publishedExecutionCount = review.items.size, projectedComponentCount = componentCount,
        excludedLegacyIdentityCount = fixture.excludedLegacyIdentityCount,
    )
}

class V2CandidateReadModelParityTest {
    private val hash = "a".repeat(64)

    private fun syntheticFixture(): CandidateFixture {
        val member = V2PublishedMember("contribution", "member", "track", "rule", 1, 1,
            apiJson.parseToJsonElement("""{"title":"Strength","sessionType":"strength","components":[{"key":"squat","targets":{"load":{"value":0,"unit":"kg"}}}]}""") as JsonObject,
            0, true)
        val item = V2PublishedExecution(2, "v2_published_execution", "published", "program", "execution",
            "stage", "logical", "host", "2026-12-01", "America/New_York", 1, "unverified", false, false, listOf(member))
        val envelope = V2PublishedExecutionEnvelope(2, "v2_published_execution_collection", "program",
            false, false, "unverified", listOf(item), listOf(V2PublicationSeal(item.executionId, hash)))
        return CandidateFixture(1, "pmv2_private_android_read_model_fixture", "program", hash, hash, hash, hash, hash,
            1, 1, 2, listOf(CandidateReviewItem("execution", listOf(CandidateReviewMember("member", "Strength", "workout", null)))),
            apiJson.encodeToJsonElement(envelope) as JsonObject)
    }

    @Test fun syntheticCandidateExercisesActualReaderAndRejectsChangedReview() {
        val fixture = syntheticFixture()
        val bytes = apiJson.encodeToString(fixture).encodeToByteArray()
        assertEquals(1, checkCandidate(bytes, sha256(bytes)).projectedComponentCount)
        assertThrows(IllegalArgumentException::class.java) { checkCandidate(bytes, hash) }
        val changed = fixture.copy(expectedReview = emptyList())
        val changedBytes = apiJson.encodeToString(changed).encodeToByteArray()
        assertThrows(IllegalArgumentException::class.java) { checkCandidate(changedBytes, sha256(changedBytes)) }
        val unknown = fixture.copy(envelope = JsonObject(fixture.envelope + ("unsupported" to kotlinx.serialization.json.JsonPrimitive(true))))
        val unknownBytes = apiJson.encodeToString(unknown).encodeToByteArray()
        assertThrows(IllegalArgumentException::class.java) { checkCandidate(unknownBytes, sha256(unknownBytes)) }
    }

    @Test fun reviewedPrivateCandidate() {
        val fixturePath = System.getenv("PAIDEUO_PMV2_ANDROID_FIXTURE")
        val fixtureHash = System.getenv("PAIDEUO_PMV2_ANDROID_FIXTURE_HASH")
        val reportPath = System.getenv("PAIDEUO_PMV2_ANDROID_REPORT")
        // Standard CI always runs the synthetic test. The real private
        // candidate is opt-in; partial configuration must fail, not skip.
        assumeTrue(listOf(fixturePath, fixtureHash, reportPath).any { it != null })
        requireNotNull(fixturePath)
        requireNotNull(fixtureHash)
        requireNotNull(reportPath)
        require(fixturePath.isNotBlank() && fixtureHash.isNotBlank() && reportPath.isNotBlank())
        var stage = "input"
        try {
            val bytes = Files.readAllBytes(Paths.get(fixturePath))
            stage = "android_read_model"
            val result = checkCandidate(bytes, fixtureHash)
            stage = "report"
            val reportJson = kotlinx.serialization.json.Json { encodeDefaults = true }.encodeToString(result)
            Files.write(Paths.get(reportPath), (reportJson + "\n").encodeToByteArray(),
                StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)
        } catch (_: Exception) {
            // Do not let JSON decoder diagnostics or assertion dumps leak
            // private prescription content into Gradle/CI output.
            throw AssertionError("Private Android candidate read-model audit failed at $stage.")
        }
    }
}
