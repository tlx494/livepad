package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Stroke
import kotlin.math.hypot

/** Whole-stroke eraser hit testing in page units. */
object HitTest {
    fun distToSegment(px: Double, py: Double, ax: Double, ay: Double, bx: Double, by: Double): Double {
        val dx = bx - ax; val dy = by - ay
        val len2 = dx * dx + dy * dy
        if (len2 == 0.0) return hypot(px - ax, py - ay)
        val t = (((px - ax) * dx + (py - ay) * dy) / len2).coerceIn(0.0, 1.0)
        return hypot(px - (ax + t * dx), py - (ay + t * dy))
    }

    fun hits(s: Stroke, x: Double, y: Double, radius: Double): Boolean {
        val reach = radius + s.width / 2
        val pts = s.points
        if (pts.isEmpty()) return false
        if (pts.size == 1) return hypot(x - pts[0].x, y - pts[0].y) <= reach
        for (i in 1 until pts.size) {
            if (distToSegment(x, y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y) <= reach) return true
        }
        return false
    }

    fun hitIds(strokes: List<Stroke>, pageId: String, x: Double, y: Double, radius: Double): List<String> =
        strokes.filter { it.pageId == pageId && hits(it, x, y, radius) }.map { it.id }
}
