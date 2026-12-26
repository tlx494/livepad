package com.danielodea.livepad.ui.kit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReadoutTest {
    @Test fun timecode() {
        assertEquals("0:00", Readout.timecode(-5))
        assertEquals("0:47", Readout.timecode(47_900))
        assertEquals("12:05", Readout.timecode(725_000))
    }

    @Test fun duration() {
        assertEquals("32 s", Readout.duration(32))
        assertEquals("1:05", Readout.duration(65))
    }

    @Test fun aud() {
        assertEquals("A$0.42", Readout.aud(0.4211))
        assertEquals("A$3.00", Readout.aud(3.0))
    }

    @Test fun warmUpCountsDown() {
        assertNull(Readout.secondsLeft(null, 0))
        assertEquals(32, Readout.secondsLeft(32_000, 0))
        assertEquals(31, Readout.secondsLeft(32_000, 1_500))
        assertEquals(0, Readout.secondsLeft(32_000, 40_000))
        assertEquals(1f, Readout.warmFraction(40_000, 0), 0.001f)
        assertEquals(0.25f, Readout.warmFraction(40_000, 30_000), 0.001f)
        assertEquals(0f, Readout.warmFraction(null, 0), 0.001f)
    }

    /** Round 4 X: with no cap known yet the level showed full and red. */
    @Test fun noCapIsNoLevel() {
        assertEquals(0f, Readout.spendFraction(0.0, 0.0), 0.001f)
        assertEquals(Readout.Tone.NORMAL, Readout.spendTone(0.0, 0.0, false))
    }

    @Test fun spend() {
        assertEquals(0.5f, Readout.spendFraction(1.5, 3.0), 0.001f)
        assertEquals(1f, Readout.spendFraction(4.0, 3.0), 0.001f)
        assertEquals(Readout.Tone.NORMAL, Readout.spendTone(1.0, 3.0, false))
        assertEquals(Readout.Tone.HIGH, Readout.spendTone(2.4, 3.0, false))
        assertEquals(Readout.Tone.PAUSED, Readout.spendTone(3.0, 3.0, true))
    }
}
