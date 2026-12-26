package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Point
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ProgressBatcherTest {
    private fun p(i: Int) = Point(i.toDouble(), 0.0, 0.5, i.toLong())

    @Test fun firstPointSendsAtOnceThenAtMost20ASecond() {
        val b = ProgressBatcher(minIntervalMs = 50)
        b.begin("s")
        assertEquals(listOf(p(0)), b.add(listOf(p(0)), nowMs = 0))
        assertNull(b.add(listOf(p(1)), nowMs = 10))
        assertNull(b.add(listOf(p(2)), nowMs = 40))
        assertEquals(listOf(p(1), p(2), p(3)), b.add(listOf(p(3)), nowMs = 50))
        assertNull(b.add(emptyList(), nowMs = 200))
    }

    @Test fun oneSecondStrokeAt120HzSendsAbout20() {
        val b = ProgressBatcher(minIntervalMs = 50)
        b.begin("s")
        var sends = 0
        var points = 0
        for (i in 0 until 120) {
            val out = b.add(listOf(p(i)), nowMs = (i * 1000L) / 120)
            if (out != null) { sends++; points += out.size }
        }
        points += b.end().size
        assertEquals(120, points)
        assert(sends in 5..21) { "sends=$sends" }
    }

    @Test fun endDropsPendingAndResets() {
        val b = ProgressBatcher(minIntervalMs = 50)
        b.begin("s")
        b.add(listOf(p(0)), 0)
        b.add(listOf(p(1)), 10)
        assertEquals(listOf(p(1)), b.end())
        assertNull(b.add(listOf(p(2)), 100))
    }
}
