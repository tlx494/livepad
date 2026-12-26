package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.StrokeProgressMsg
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteInkTest {
    private fun p(i: Int) = Point(i.toDouble(), 0.0, 0.5, i.toLong())
    private fun msg(id: String, vararg pts: Point) = StrokeProgressMsg(id, "p1", "pen", "#000000", 5.0, pts.toList(), "web")

    @Test fun pointsAccumulateAndStrokeAddReplaces() {
        val r = RemoteInk()
        r.progress(msg("s", p(0), p(1)), 0)
        r.progress(msg("s", p(2)), 50)
        assertEquals(3, r.strokes("p1").single().points.size)
        assertTrue(r.strokes("p2").isEmpty())
        r.finished("s")
        assertTrue(r.isEmpty())
    }

    @Test fun staleAfterFiveSeconds() {
        val r = RemoteInk()
        r.progress(msg("a", p(0)), 0)
        r.progress(msg("b", p(0)), 3000)
        assertTrue(r.prune(5001))
        assertEquals(listOf("b"), r.strokes("p1").map { it.id })
    }
}
