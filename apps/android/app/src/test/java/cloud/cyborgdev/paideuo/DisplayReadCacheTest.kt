package cloud.cyborgdev.paideuo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DisplayReadCacheTest {
    @Test
    fun cacheIsBoundedExpiresAndCannotReuseAnotherAccountOrDate() {
        var now = 100L
        val cache = DisplayReadCache<Pair<String, String>, String>(capacity = 2, ttlMs = 30, now = { now })
        val a = "owner-a" to "2026-12-14"
        val b = "owner-b" to "2026-12-14"
        val c = "owner-a" to "2026-12-15"
        cache.put(a, "first")
        assertEquals("first", cache.fresh(a))
        assertNull(cache.fresh(b))
        assertNull(cache.fresh(c))
        now += 30
        assertNull(cache.fresh(a))
        assertEquals("first", cache.peek(a))
        cache.put(a, "updated")
        cache.put(b, "other")
        cache.put(c, "tomorrow")
        assertNull(cache.peek(a))
        cache.remove(c)
        assertNull(cache.fresh(c))
        cache.clear()
        assertNull(cache.peek(b))
    }
}
