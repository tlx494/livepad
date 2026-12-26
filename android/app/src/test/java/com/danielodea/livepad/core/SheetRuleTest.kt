package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SheetRuleTest {
    private val s = SheetStops(100f, 300f, 550f)

    @Test fun thePageAlwaysKeepsItsShare() {
        assertEquals(560f, SheetRule.stops(800f, 100f, 300f, 700f, 200f).high, 0.01f)
        // the least it must have counts when the share is smaller
        assertEquals(500f, SheetRule.stops(800f, 100f, 300f, 700f, 300f).high, 0.01f)
    }

    @Test fun onALowScreenTheOptionsGiveWayBeforeThePage() {
        assertEquals(SheetStops(100f, 150f, 150f), SheetRule.stops(350f, 100f, 300f, 700f, 200f))
        // even with no room at all the row stays
        assertEquals(SheetStops(100f, 100f, 100f), SheetRule.stops(150f, 100f, 300f, 700f, 200f))
    }

    @Test fun itRestsAtTheNearestPlace() {
        assertEquals(SheetAt.LOW, SheetRule.settle(s, 180f, 0f))
        assertEquals(SheetAt.MIDDLE, SheetRule.settle(s, 220f, 0f))
        assertEquals(SheetAt.HIGH, SheetRule.settle(s, 440f, 0f))
    }

    @Test fun aFlickCarriesOn() {
        assertEquals(SheetAt.HIGH, SheetRule.settle(s, 310f, 1500f))
        assertEquals(SheetAt.LOW, SheetRule.settle(s, 290f, -1500f))
        assertEquals(SheetAt.LOW, SheetRule.settle(s, 540f, -9000f))
    }

    @Test fun aTapGoesUpAndFromTheTopDown() {
        assertEquals(SheetAt.MIDDLE, SheetRule.next(s, SheetAt.LOW))
        assertEquals(SheetAt.HIGH, SheetRule.next(s, SheetAt.MIDDLE))
        assertEquals(SheetAt.LOW, SheetRule.next(s, SheetAt.HIGH))
    }

    @Test fun withNoSlidersThereAreTwoPlaces() {
        val two = SheetStops(100f, 300f, 300f)
        assertEquals(SheetAt.LOW, SheetRule.next(two, SheetAt.MIDDLE))
        assertNull(SheetRule.up(two, SheetAt.MIDDLE))
        assertEquals(SheetAt.MIDDLE, SheetRule.settle(two, 290f, 4000f))
        // he had left it at the top while there were sliders
        assertEquals(SheetAt.LOW, SheetRule.down(two, SheetAt.HIGH))
        assertEquals(SheetAt.LOW, SheetRule.next(two, SheetAt.HIGH))
    }

    @Test fun drawingNeverMovesIt() {
        assertFalse(SheetRule.takes(penDown = true, sincePenMs = null, byPen = false))
        assertFalse(SheetRule.takes(penDown = true, sincePenMs = null, byPen = true))
        assertFalse(SheetRule.takes(penDown = false, sincePenMs = 100, byPen = false))
        assertTrue(SheetRule.takes(penDown = false, sincePenMs = 100, byPen = true))
        assertTrue(SheetRule.takes(penDown = false, sincePenMs = 300, byPen = false))
        assertTrue(SheetRule.takes(penDown = false, sincePenMs = null, byPen = false))
    }

    @Test fun anUnknownPlaceIsTheMiddle() {
        assertEquals(SheetAt.HIGH, SheetAt.parse("HIGH"))
        assertEquals(SheetAt.MIDDLE, SheetAt.parse(null))
        assertEquals(SheetAt.MIDDLE, SheetAt.parse("SIDEWAYS"))
    }
}
