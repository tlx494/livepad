package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.Stroke
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HitTestTest {
    private fun line(id: String, x0: Double, y0: Double, x1: Double, y1: Double, page: String = "p1") =
        Stroke(id, page, "pen", "#000000", 4.0, listOf(Point(x0, y0, 1.0, 0), Point(x1, y1, 1.0, 10)))

    @Test fun segmentDistance() {
        assertEquals(5.0, HitTest.distToSegment(5.0, 5.0, 0.0, 0.0, 10.0, 0.0), 1e-9)
        assertEquals(5.0, HitTest.distToSegment(-3.0, 4.0, 0.0, 0.0, 10.0, 0.0), 1e-9)
    }

    @Test fun hitsStrokeWithinRadiusPlusHalfWidth() {
        val s = line("a", 0.0, 0.0, 100.0, 0.0)
        assertTrue(HitTest.hits(s, 50.0, 9.0, radius = 7.0))
        assertFalse(HitTest.hits(s, 50.0, 20.0, radius = 7.0))
    }

    @Test fun singlePointStroke() {
        val s = Stroke("d", "p1", "pen", "#000000", 2.0, listOf(Point(10.0, 10.0, 1.0, 0)))
        assertTrue(HitTest.hits(s, 12.0, 10.0, 2.0))
    }

    @Test fun erasesOnlyCurrentPage() {
        val strokes = listOf(line("a", 0.0, 0.0, 100.0, 0.0), line("b", 0.0, 0.0, 100.0, 0.0, page = "p2"))
        assertEquals(listOf("a"), HitTest.hitIds(strokes, "p1", 50.0, 1.0, 5.0))
    }
}
