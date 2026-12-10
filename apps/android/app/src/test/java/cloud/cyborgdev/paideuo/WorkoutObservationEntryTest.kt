package cloud.cyborgdev.paideuo

import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class WorkoutObservationEntryTest {
    private val cue = MeasurementPrompt(
        "4x4:bike:2:1", "section-1",
        MeasurementCue(seconds = 300, power = true, talk = false, bout = 2, minute = 1, bikeFields = true),
        "bike", "Cycling", 100_000L, 300L, 300L,
    )

    @Test
    fun focusedAndStandardObservationEditorsUseTheSameCueIdentityAndValidation() {
        val draft = ObservationDraft(watts = "165", rpm = "78", resistance = "8")
        val payload = checkNotNull(draft.payload(cue))
        assertEquals(JsonPrimitive("bike"), payload["componentKey"])
        assertEquals(JsonPrimitive("section-1"), payload["sectionId"])
        assertEquals(JsonPrimitive(100_000L), payload["sectionStartedAt"])
        assertEquals(JsonPrimitive(300L), payload["cueSeconds"])
        assertEquals(JsonPrimitive(2), payload["bout"])
        assertEquals(JsonPrimitive(1), payload["minute"])
        assertEquals(JsonPrimitive(165.0), payload["watts"])
        assertEquals(JsonPrimitive(78.0), payload["rpm"])
        assertEquals(JsonPrimitive(8.0), payload["resistance"])
        assertFalse("talk" in payload)

        assertNull(draft.copy(watts = "-10").payload(cue))
        assertNull(draft.copy(rpm = "1001").payload(cue))
        assertNull(draft.copy(resistance = "oops").payload(cue))
        assertNull(ObservationDraft().payload(cue))
    }

    @Test
    fun talkOnlyProtocolCannotAccidentallySubmitHiddenCyclingFields() {
        val walking = cue.copy(
            cue = MeasurementCue(seconds = 120, power = false, talk = true),
        )
        assertNull(ObservationDraft(watts = "200").payload(walking))
        val payload = checkNotNull(ObservationDraft(talk = "EQ", watts = "200").payload(walking))
        assertEquals(JsonPrimitive("EQ"), payload["talk"])
        assertFalse("watts" in payload)
        assertFalse("rpm" in payload)
        assertNull(ObservationDraft(talk = "unexpected").payload(walking))
    }

    @Test
    fun draftsRoundTripThroughTheSavedUiStateSerialization() {
        val original = ObservationDraft(watts = "165.5", rpm = "76", talk = "POS")
        assertEquals(original, apiJson.decodeFromString<ObservationDraft>(apiJson.encodeToString(original)))
    }
}
