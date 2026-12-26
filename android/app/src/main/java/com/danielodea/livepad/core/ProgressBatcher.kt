package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Point

/**
 * Batches the points of a stroke in progress for `stroke.progress`: the first point goes at once,
 * then the points added since the last send, at most once per [minIntervalMs] (50 ms = 20 a second).
 */
class ProgressBatcher(private val minIntervalMs: Long = 50) {
    private var active = false
    private var lastSentMs: Long? = null
    private val pending = ArrayList<Point>()

    fun begin(@Suppress("UNUSED_PARAMETER") strokeId: String) {
        active = true; lastSentMs = null; pending.clear()
    }

    /** Adds new points; returns the batch to send now, or null to wait. */
    fun add(points: List<Point>, nowMs: Long): List<Point>? {
        if (!active) return null
        pending.addAll(points)
        if (pending.isEmpty()) return null
        val last = lastSentMs
        if (last != null && nowMs - last < minIntervalMs) return null
        lastSentMs = nowMs
        return ArrayList(pending).also { pending.clear() }
    }

    /** Stroke finished: the points not yet sent (the `stroke.add` carries them anyway). */
    fun end(): List<Point> {
        active = false
        return ArrayList(pending).also { pending.clear() }
    }
}
