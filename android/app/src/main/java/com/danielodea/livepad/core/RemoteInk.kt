package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeProgressMsg

/**
 * Ink another client is drawing right now (`stroke.progress`): points add up per stroke id, the
 * finished `stroke.add` replaces it, and a stroke with no update for [staleMs] is dropped.
 */
class RemoteInk(private val staleMs: Long = 5000) {
    private val live = LinkedHashMap<String, Pair<Stroke, Long>>()

    @Synchronized fun progress(m: StrokeProgressMsg, nowMs: Long) {
        val old = live[m.id]?.first
        val s = old?.copy(points = old.points + m.points) ?: Stroke(m.id, m.pageId, m.tool, m.color, m.width, m.points)
        live[m.id] = s to nowMs
    }

    @Synchronized fun finished(id: String) { live.remove(id) }

    /** Drops stale strokes; true when something was dropped. */
    @Synchronized fun prune(nowMs: Long): Boolean = live.entries.removeAll { nowMs - it.value.second > staleMs }

    @Synchronized fun strokes(pageId: String?): List<Stroke> = live.values.map { it.first }.filter { it.pageId == pageId }

    @Synchronized fun isEmpty() = live.isEmpty()
}
