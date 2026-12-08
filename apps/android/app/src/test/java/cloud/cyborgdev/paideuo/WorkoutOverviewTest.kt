package cloud.cyborgdev.paideuo

import cloud.cyborgdev.paideuo.contracts.models.PrescriptionSnapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WorkoutOverviewTest {
    private val prescription = apiJson.decodeFromString<PrescriptionSnapshot>(
        """
        {
            "title": "Strength Basics", "sessionType": "strength", "description": "", "notes": "", "plannedDurationMin": null, "plannedIntensity": null,
            "components": [
                {"key":"squat", "name":"Back Squat", "instructions":"", "durationMin":null, "classification":"strength", "targets":{"sets":5}},
                {"key":"bench", "name":"Bench Press", "instructions":"", "durationMin":null, "classification":"strength", "targets":{"sets":4}},
                {"key":"row", "name":"Row", "instructions":"", "durationMin":null, "classification":"strength", "targets":{"sets":3}},
                {"key":"curl", "name":"Curl", "instructions":"", "durationMin":null, "classification":"strength", "optional":true}
            ]
        }
        """.trimIndent(),
    )

    @Test
    fun countsRequiredStrengthSetsAndCapsExtraSetsPerExercise() {
        val set = StrengthSet(135.0, "lb", "5", 7.0)
        val progress = WorkoutProgress(components = mapOf(0 to ComponentProgress(List(3) { set })))
        assertEquals(OverviewProgress(3, 12, "sets"), prescription.overviewProgress(progress))

        val extra = progress.copy(components = mapOf(
            0 to ComponentProgress(List(6) { set }, ComponentStatus.Complete),
            3 to ComponentProgress(List(3) { set }, ComponentStatus.Complete),
        ))
        assertEquals(OverviewProgress(5, 12, "sets"), prescription.overviewProgress(extra))
    }

    @Test
    fun usesRequiredComponentCompletionWhenSetsAreIncompleteOrInapplicable() {
        val components = prescription.components
        val progress = WorkoutProgress(components = mapOf(
            0 to ComponentProgress(status = ComponentStatus.Complete),
            1 to ComponentProgress(status = ComponentStatus.Skipped),
            3 to ComponentProgress(status = ComponentStatus.Complete),
        ))
        val withoutTarget = prescription.copy(components = components.toMutableList().apply {
            this[1] = this[1].copy(targets = null)
        })
        val expected = OverviewProgress(1, 3, "components")
        assertEquals(expected, withoutTarget.overviewProgress(progress))
        for (type in listOf(PrescriptionSnapshot.SessionType.conditioning, PrescriptionSnapshot.SessionType.mobility)) {
            assertEquals(expected, prescription.copy(sessionType = type).overviewProgress(progress))
        }
        assertNull(prescription.copy(components = emptyList()).overviewProgress(null))
        assertNull(prescription.copy(components = listOf(components.last())).overviewProgress(progress))
    }

    @Test
    fun selectionAndPrimaryActionFollowExecutionState() {
        val execution = WorkoutExecution(
            "execution", "https://paideuo.example", "owner", "session", "2026-12-08", "{}", "rev",
            state = ExecutionState.paused,
        ).withProgress(WorkoutProgress(selected = 1))
        assertEquals(1, overviewPosition(execution, prescription.components, null))
        assertEquals("Resume Bench Press", overviewAction(execution, "Bench Press"))
        assertEquals("Continue workout", overviewAction(execution, null))
        val review = execution.withProgress(execution.progress.copy(reviewing = true))
        assertNull(overviewPosition(review, prescription.components, null))
        assertEquals("Review workout", overviewAction(review, null))
        assertEquals("View results", overviewAction(review.copy(state = ExecutionState.synced), null))
        assertEquals("Start workout", overviewAction(null, null))
    }
}
