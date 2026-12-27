package cloud.cyborgdev.paideuo

// In-memory display data only. The caller supplies an account/session-scoped
// key, invalidates after writes, and never uses this cache to grant authority.
internal class DisplayReadCache<K, V : Any>(
    private val capacity: Int,
    private val ttlMs: Long = 30_000,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    private data class Entry<V>(val value: V, val stored: Long)
    private val entries = linkedMapOf<K, Entry<V>>()

    init {
        require(capacity > 0 && ttlMs > 0)
    }

    @Synchronized
    fun peek(key: K): V? = entries[key]?.value

    @Synchronized
    fun fresh(key: K): V? = entries[key]?.takeIf { now() - it.stored in 0L until ttlMs }?.value

    @Synchronized
    fun put(key: K, value: V) {
        entries.remove(key)
        entries[key] = Entry(value, now())
        while (entries.size > capacity) entries.remove(entries.keys.first())
    }

    @Synchronized
    fun remove(key: K) {
        entries.remove(key)
    }

    @Synchronized
    fun clear() {
        entries.clear()
    }
}
