package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Point
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Round 3 F: a finished stroke is sent on pen up from the app's own points, not when androidx.ink
 * hands it back after its next frame (round 2 C acceptance 6: on the headless emulator that waited
 * for an unrelated redraw).
 */
class StrokeHandoffTest {
    private fun p(i: Int) = Point(i * 10.0, 5.0, 0.5, 1000L + i)

    @Test fun penUpGivesTheWholeStrokeAtOnce() {
        val h = StrokeHandoff()
        h.begin("st_1", "pg_1", "pen", "#1C1C1E", 5.0)
        h.add(listOf(p(0)))
        h.add(listOf(p(1), p(2)))
        h.add(listOf(p(3)))
        val s = h.finish()!!
        assertEquals("st_1", s.id)
        assertEquals("pg_1", s.pageId)
        assertEquals("pen", s.tool)
        assertEquals(5.0, s.width, 0.0)
        assertEquals(listOf(p(0), p(1), p(2), p(3)), s.points)
    }

    @Test fun inkHandingTheStrokeBackLaterDoesNotSendItAgain() {
        val h = StrokeHandoff()
        h.begin("st_1", "pg_1", "pen", "#1C1C1E", 5.0)
        h.add(listOf(p(0), p(1)))
        val sent = h.finish()!!
        // androidx.ink's onStrokesFinished, maybe much later
        assertEquals(sent, h.claim("st_1"))
        assertNull(h.claim("st_1"))
    }

    @Test fun aRepeatedSampleIsKeptOnceAndNoPointsMeansNothingToSend() {
        val h = StrokeHandoff()
        h.begin("st_1", "pg_1", "highlighter", "#FFD60A", 20.0)
        assertNull(h.finish())
        h.begin("st_2", "pg_1", "pen", "#1C1C1E", 5.0)
        h.add(listOf(p(0), p(0), p(1)))
        assertEquals(2, h.finish()!!.points.size)
    }

    @Test fun cancelForgetsTheStroke() {
        val h = StrokeHandoff()
        h.begin("st_1", "pg_1", "pen", "#1C1C1E", 5.0)
        h.add(listOf(p(0)))
        h.cancel()
        assertNull(h.finish())
        assertNull(h.claim("st_1"))
    }

    @Test fun onlyTheLastFewSentStrokesAreRemembered() {
        val h = StrokeHandoff(remember = 2)
        for (i in 1..3) {
            h.begin("st_$i", "pg_1", "pen", "#1C1C1E", 5.0)
            h.add(listOf(p(i)))
            assertTrue(h.finish() != null)
        }
        assertNull(h.claim("st_1"))
        assertFalse(h.claim("st_3") == null)
    }
}
