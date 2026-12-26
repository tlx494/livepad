package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ScribbleTest {
    private fun run(s: Scribble, seconds: Float, level: Float, on: Boolean = true, fps: Int = 120) =
        repeat((seconds * fps).toInt()) { s.step(1f / fps, level, on) }
    private fun Scribble.ys() = (0 until size).map { y(it) }
    private fun Scribble.tall() = ys().max() - ys().min()

    @Test fun silenceIsANearlyFlatLineThatStillMoves() {
        val s = Scribble()
        run(s, 4f, Scribble.heard(0.0))
        assertTrue("was ${s.tall()}", s.tall() in 0.3f..1.5f)
        // the noise of a quiet room is silence too
        assertEquals(0f, Scribble.heard(0.004), 0f)
    }

    @Test fun louderIsBigger() {
        val soft = Scribble().also { run(it, 4f, Scribble.heard(0.02)) }.tall()
        val loud = Scribble().also { run(it, 4f, Scribble.heard(0.15)) }.tall()
        assertTrue("$soft $loud", soft > 4f && loud > soft * 1.8f)
    }

    @Test fun theLoudestStaysInItsPlace() {
        val s = Scribble()
        run(s, 6f, 1f)
        assertTrue(s.ys().all { it in 2f..Scribble.HEIGHT - 2f })
        assertTrue((0 until s.size).all { s.x(it) <= Scribble.WIDTH - 2f })
    }

    @Test fun itIsLoopyHandwriting() {
        // the line goes back over itself: not every point is to the right of the one before
        val s = Scribble()
        run(s, 3f, 0.6f)
        val xs = (0 until s.size).map { s.x(it) }
        assertTrue(xs.zipWithNext().any { (a, b) -> b < a } && xs.zipWithNext().any { (a, b) -> b > a })
    }

    @Test fun switchedOffItRunsOut() {
        val s = Scribble()
        run(s, 4f, 0.5f)
        val before = s.size
        run(s, 0.5f, 0f, on = false)
        assertTrue(s.size in 1 until before)
        run(s, 4f, 0f, on = false)
        assertTrue(s.empty)
    }

    @Test fun aLateFrameLeavesTheLineSmooth() {
        val slow = Scribble().also { run(it, 3f, 0.6f, fps = 20) }
        // no gap wider than a sixtieth of a second makes
        val gaps = (1 until slow.size).map { kotlin.math.hypot(slow.x(it) - slow.x(it - 1), slow.y(it) - slow.y(it - 1)) }
        assertTrue("was ${gaps.max()}", gaps.max() < 4f)
    }

    @Test fun itNeverOutgrowsItsRoom() {
        val s = Scribble()
        run(s, 20f, 0.3f, fps = 240)
        assertTrue(s.size in 1..480)
    }

    @Test fun withAnimationsOffItStepsWithTheVoice() {
        assertEquals(0, Scribble.dots(Scribble.heard(0.0)))
        assertEquals(5, Scribble.dots(Scribble.heard(0.3)))
        val steps = listOf(0.0, 0.01, 0.03, 0.08, 0.15, 0.25).map { Scribble.dots(Scribble.heard(it)) }
        assertEquals(steps.sorted(), steps)
        assertTrue(steps.toSet().size >= 4)
    }

    /** One frame of a full line, the arithmetic only; drawing it is timed in androidTest/ScribbleCostTest. */
    @Test fun aFrameCostsNextToNothing() {
        val s = Scribble()
        run(s, 5f, 0.5f)
        var sum = 0f
        fun frame() { s.step(1f / 60, 0.5f, true); for (i in 0 until s.size) sum += s.x(i) + s.y(i) }
        repeat(2000) { frame() }
        val t = System.nanoTime()
        repeat(2000) { frame() }
        val us = (System.nanoTime() - t) / 2000 / 1000.0
        println("scribble frame: %.1f us for %d points".format(us, s.size))
        // a frame at 120 Hz has 8300 us
        assertTrue("$us us $sum", us < 500)
    }
}
