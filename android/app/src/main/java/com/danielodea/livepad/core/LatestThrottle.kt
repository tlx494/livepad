package com.danielodea.livepad.core

/** Passes the first value at once, then at most one per [intervalMs]; [flush] hands over the last value held back. */
class LatestThrottle<T : Any>(private val intervalMs: Long) {
    private var lastSentMs: Long? = null
    private var held: T? = null

    fun offer(value: T, nowMs: Long): T? {
        val last = lastSentMs
        if (last == null || nowMs - last >= intervalMs) {
            lastSentMs = nowMs; held = null
            return value
        }
        held = value
        return null
    }

    fun flush(): T? = held.also { held = null; lastSentMs = null }
}
