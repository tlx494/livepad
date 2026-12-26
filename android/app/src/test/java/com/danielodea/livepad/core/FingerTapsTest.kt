package com.danielodea.livepad.core

import android.view.MotionEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FingerTapsTest {
    private val taps = FingerTaps(slopPx = 20f)

    @Test fun twoFingersUndoAndThreeRedo() {
        taps.down(0, 0, 100f, 100f); taps.down(40, 1, 300f, 100f)
        taps.move(0, 104f, 98f)
        assertEquals(2, taps.up(150))

        taps.down(1000, 0, 100f, 100f); taps.down(1030, 1, 300f, 100f); taps.down(1060, 2, 500f, 100f)
        assertEquals(3, taps.up(1200))
    }

    @Test fun aPinchOrAPanIsNoTapHoweverItEnds() {
        taps.down(0, 0, 100f, 100f); taps.down(20, 1, 300f, 100f)
        taps.move(1, 340f, 100f)
        taps.move(1, 300f, 100f) // back where it began
        assertNull(taps.up(200))
    }

    @Test fun restingFingersAreNoTap() {
        taps.down(0, 0, 100f, 100f); taps.down(20, 1, 300f, 100f)
        assertNull(taps.up(600))
    }

    @Test fun oneFingerDrawsAndFourAreAHand() {
        taps.down(0, 0, 100f, 100f)
        assertNull(taps.up(80))
        for (i in 0..3) taps.down(1000L + i, i, 100f * i, 0f)
        assertNull(taps.up(1100))
    }

    @Test fun aHandBesideThePenIsNoTap() {
        taps.down(0, 0, 100f, 100f); taps.spoil(); taps.down(20, 1, 300f, 100f)
        assertNull(taps.up(100))
        // the next one counts again
        taps.down(500, 0, 100f, 100f); taps.down(520, 1, 300f, 100f)
        assertEquals(2, taps.up(600))
    }

    @Test fun samsungSendsItsOwnActionsWhileThePenButtonIsHeld() {
        assertEquals(MotionEvent.ACTION_DOWN, SPen.action(211))
        assertEquals(MotionEvent.ACTION_UP, SPen.action(212))
        assertEquals(MotionEvent.ACTION_MOVE, SPen.action(213))
        assertEquals(MotionEvent.ACTION_CANCEL, SPen.action(214))
        assertNull(SPen.action(MotionEvent.ACTION_MOVE))
    }

    @Test fun aLightHandGetsAFullerLine() {
        assertEquals(0.4f, Pressure.NORMAL.of(0.4f), 0.0001f)
        assertTrue(Pressure.LIGHT.of(0.4f) > 0.5f)
        assertTrue(Pressure.FIRM.of(0.4f) < 0.3f)
        for (p in Pressure.entries) { assertEquals(0f, p.of(0f), 0.0001f); assertEquals(1f, p.of(1f), 0.0001f) }
    }
}
