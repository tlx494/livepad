package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.XY
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/** Examine lasso geometry, in page units. */
object Lasso {
    const val MIN_AREA = 100.0 // page units squared (10 x 10)
    const val SIMPLIFY_TOLERANCE = 1.5

    fun area(poly: List<XY>): Double {
        var a = 0.0
        for (i in poly.indices) {
            val p = poly[i]; val q = poly[(i + 1) % poly.size]
            a += p.x * q.y - q.x * p.y
        }
        return abs(a) / 2.0
    }

    fun contains(poly: List<XY>, x: Double, y: Double): Boolean {
        var inside = false
        var j = poly.size - 1
        for (i in poly.indices) {
            val a = poly[i]; val b = poly[j]
            if ((a.y > y) != (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside
            j = i
        }
        return inside
    }

    fun bounds(poly: List<XY>): List<Double> {
        var x0 = Double.MAX_VALUE; var y0 = Double.MAX_VALUE; var x1 = -Double.MAX_VALUE; var y1 = -Double.MAX_VALUE
        for (p in poly) { x0 = min(x0, p.x); y0 = min(y0, p.y); x1 = max(x1, p.x); y1 = max(y1, p.y) }
        return listOf(x0, y0, x1, y1)
    }

    /** Ramer-Douglas-Peucker on an open polyline. */
    fun simplify(points: List<XY>, tolerance: Double): List<XY> {
        if (points.size < 3) return points
        val keep = BooleanArray(points.size)
        keep[0] = true; keep[points.size - 1] = true
        val stack = ArrayDeque<Pair<Int, Int>>()
        stack.addLast(0 to points.size - 1)
        while (stack.isNotEmpty()) {
            val (s, e) = stack.removeLast()
            var maxD = 0.0; var idx = -1
            for (i in s + 1 until e) {
                val d = HitTest.distToSegment(points[i].x, points[i].y, points[s].x, points[s].y, points[e].x, points[e].y)
                if (d > maxD) { maxD = d; idx = i }
            }
            if (idx >= 0 && maxD > tolerance) {
                keep[idx] = true
                stack.addLast(s to idx); stack.addLast(idx to e)
            }
        }
        return points.filterIndexed { i, _ -> keep[i] }
    }

    /**
     * Turns a raw lasso path into a closed polygon (implicitly closed, last point != first), or null
     * when it is too small to mean anything.
     */
    fun build(raw: List<XY>, @Suppress("UNUSED_PARAMETER") t0: Long, @Suppress("UNUSED_PARAMETER") t1: Long): List<XY>? {
        if (raw.size < 3) return null
        var pts = simplify(raw, SIMPLIFY_TOLERANCE)
        // Drop a closing point that nearly repeats the start.
        while (pts.size > 3 && hypot(pts.last().x - pts.first().x, pts.last().y - pts.first().y) < 2 * SIMPLIFY_TOLERANCE) {
            pts = pts.dropLast(1)
        }
        if (pts.size < 3 || area(pts) < MIN_AREA) return null
        return pts
    }
}
