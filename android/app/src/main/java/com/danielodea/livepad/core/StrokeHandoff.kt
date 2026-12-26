package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.Stroke

/**
 * Builds the finished stroke from the app's own pen samples so it can be sent on pen up.
 *
 * androidx.ink returns a finished stroke through `onStrokesFinished` only after it has drawn another
 * frame; on the headless emulator that waited for an unrelated redraw (round 2 C, acceptance 6). The
 * canvas sends [finish]'s stroke at once and later uses [claim] to pair ink's stroke with it, so the
 * stroke is sent exactly once. Points are page units with session time, as `stroke.progress` uses.
 */
class StrokeHandoff(private val remember: Int = 16) {
    private class Open(val id: String, val pageId: String, val tool: String, val color: String, val width: Double) {
        val points = ArrayList<Point>()
    }

    private var open: Open? = null
    private val sent = LinkedHashMap<String, Stroke>()

    fun begin(id: String, pageId: String, tool: String, color: String, width: Double) {
        open = Open(id, pageId, tool, color, width)
    }

    /** Samples of the open stroke; a sample equal to the previous one is dropped. */
    fun add(points: List<Point>) {
        val o = open ?: return
        for (pt in points) if (o.points.lastOrNull() != pt) o.points += pt
    }

    /** Pen up: the stroke to send now, or null when there is none (no samples, or nothing open). */
    fun finish(): Stroke? {
        val o = open ?: return null
        open = null
        if (o.points.isEmpty()) return null
        val s = Stroke(o.id, o.pageId, o.tool, o.color, o.width, ArrayList(o.points))
        sent[s.id] = s
        while (sent.size > remember) sent.remove(sent.keys.first())
        return s
    }

    fun cancel() {
        open = null
    }

    /** Ink handed back stroke [id]: the stroke that was already sent for it (once), else null. */
    fun claim(id: String): Stroke? = sent.remove(id)
}
