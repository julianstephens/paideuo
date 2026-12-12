package cloud.cyborgdev.paideuo

import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StrengthLoadHistoryTest {
    @Test fun parsesPreviousSetWithoutChangingItsUnitOrConvertingWeight() {
        val payload = apiJson.parseToJsonElement("""
            {"latest":{"date":"2026-12-07","exerciseName":"Weighted pull-up",
            "setNumber":3,"reps":"4","load":{"value":12.5,"unit":"kg"}}}
        """).jsonObject
        val history = requireNotNull(LastStrengthLoad.from(payload))
        assertEquals("2026-12-07", history.date)
        assertEquals(3, history.setNumber)
        assertEquals("12.5 kg · 4 reps", history.summary)
        val missing = apiJson.parseToJsonElement("""{"latest":null}""").jsonObject
        assertNull(LastStrengthLoad.from(missing))
    }

    @Test fun newStrengthSetRequiresSelectableLoadUnit() {
        val ok = StrengthSetDraft(0, load = "10", unit = "lb", reps = "5")
        val kg = ok.copy(unit = "kg")
        assertTrue(ok.actual() != null)
        assertTrue(kg.actual() != null)
        assertNull(ok.copy(unit = "").actual())
        assertNull(ok.copy(unit = "stones").actual())
        // Load-free bodyweight sets remain supported without requiring a unit.
        assertTrue(ok.copy(load = "", unit = "").actual() != null)
    }

    @Test fun completedWorkoutShowsDistinctActualLoadsNotPrescribedTargets() {
        val sets = listOf(
            StrengthSet(10.0, "lb", "5", null),
            StrengthSet(10.0, "lb", "5", null),
            StrengthSet(12.5, "kg", "4", null),
            StrengthSet(null, null, "3", null),
        )
        assertEquals(listOf("10 lb", "12.5 kg"), distinctRecordedLoads(sets))
    }
    @Test
    fun loadHistoryRequiresLoadedDefinitionOrExplicitLegacyTarget() {
        org.junit.Assert.assertFalse(showStrengthLoadHistory("unloaded", false, true))
        org.junit.Assert.assertFalse(showStrengthLoadHistory("unknown", null, true))
        org.junit.Assert.assertTrue(showStrengthLoadHistory("loaded", true, false))
        org.junit.Assert.assertFalse(showStrengthLoadHistory(null, null, false))
        org.junit.Assert.assertTrue(showStrengthLoadHistory(null, null, true))
    }
}
