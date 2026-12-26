package com.danielodea.livepad.core

import com.danielodea.livepad.core.TouchRule.Act
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TouchRuleTest {
    @Test fun `a thumb writes by default`() =
        assertEquals(Act.TOOL, TouchRule.down(pen = false, fingerDraws = true, msSincePen = null))

    @Test fun `the pen always writes`() {
        assertEquals(Act.TOOL, TouchRule.down(pen = true, fingerDraws = false, msSincePen = null))
        assertEquals(Act.TOOL, TouchRule.down(pen = true, fingerDraws = true, msSincePen = 0))
    }

    @Test fun `a finger moves the page when finger drawing is off`() =
        assertEquals(Act.PAN, TouchRule.down(pen = false, fingerDraws = false, msSincePen = null))

    @Test fun `a palm beside the pen leaves no mark`() {
        assertEquals(Act.IGNORE, TouchRule.down(pen = false, fingerDraws = true, msSincePen = 200))
        assertEquals(Act.TOOL, TouchRule.down(pen = false, fingerDraws = true, msSincePen = 5000))
    }

    /** Round 4 X: turning the phone with the pen down threw the line away. */
    @Test fun `a line is kept when the touch is taken away from the pen or by turning the phone`() {
        assertTrue(TouchRule.keepOnCancel(pen = true, turned = false))
        assertTrue(TouchRule.keepOnCancel(pen = false, turned = true))
        assertFalse(TouchRule.keepOnCancel(pen = false, turned = false))
    }

    @Test fun `a second finger at once means pan and zoom`() =
        assertTrue(TouchRule.secondFingerPans(movedPx = 12f, slopPx = 60f))

    @Test fun `a second finger during a real line does not throw the line away`() {
        assertFalse(TouchRule.secondFingerPans(movedPx = 400f, slopPx = 60f))
    }
}
