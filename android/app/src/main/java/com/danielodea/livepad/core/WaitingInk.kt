package com.danielodea.livepad.core

/**
 * Finished strokes the page does not hold yet, drawn meanwhile so a line does not blink on pen up. A stroke the
 * page has held once is never waiting again: when it leaves the page it was undone or erased.
 */
class WaitingInk<T> {
    private val items = LinkedHashMap<String, Pair<T, Long>>()
    private val held = HashSet<String>()

    fun ids(): Set<String> = items.keys

    fun waiting(): List<T> = items.values.map { it.first }

    /** Ink handed a finished stroke back. */
    fun finished(id: String, item: T, now: Long) {
        if (id !in held) items[id] = item to now
    }

    /** The page now holds [strokeIds]. */
    fun page(strokeIds: Set<String>, now: Long) {
        held += strokeIds
        items.entries.removeAll { (id, v) -> id in held || now - v.second > KEEP_MS }
    }

    private companion object {
        const val KEEP_MS = 3000L
    }
}
