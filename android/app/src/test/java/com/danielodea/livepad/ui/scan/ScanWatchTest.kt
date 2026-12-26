package com.danielodea.livepad.ui.scan

import com.danielodea.livepad.ui.scan.ScanWatch.Line
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ScanWatchTest {
    private val code = "livepad://pair?host=192.168.1.2%3A7777&code=0123456789abcdef-_ABCD"

    @Test fun saysWhereTheCodeIsAfterEightSeconds() {
        val w = ScanWatch(1000)
        assertEquals(Line.LOOKING, w.line(8999))
        assertEquals(Line.WHERE, w.line(9000))
    }

    @Test fun aForeignCodeIsNamedForAMomentAndTheSearchGoesOn() {
        val w = ScanWatch(0)
        assertNull(w.seen(listOf("https://example.com/?token=x"), 1000))
        assertEquals(Line.FOREIGN, w.line(1000))
        assertEquals(Line.LOOKING, w.line(3500))
        assertNotNull(w.seen(listOf("https://example.com", code), 4000))
        assertEquals(Line.FOUND, w.line(20_000))
    }

    @Test fun aCodeSeenButNotReadYetIsNoForeignCode() {
        val w = ScanWatch(0)
        assertNull(w.seen(listOf(""), 100))
        assertEquals(Line.LOOKING, w.line(100))
    }

    @Test fun oneCodeIsHandedOnOnce() {
        val w = ScanWatch(0)
        assertEquals("0123456789abcdef-_ABCD", w.seen(listOf(code), 10)?.code)
        assertNull(w.seen(listOf(code), 40))
    }

    @Test fun damagedLinksAreForeignNotACrash() {
        val w = ScanWatch(0)
        assertNull(w.seen(listOf("livepad://pair?host=%zz&token=1", "livepad://", ""), 0))
        assertEquals(Line.FOREIGN, w.line(0))
    }
}

class AutoZoomTest {
    @Test fun zoomsInOnceAndBackOutWhenItDidNotHelp() {
        val z = AutoZoom()
        assertTrue(z.wanted(2.4f, 0))
        assertFalse(z.wanted(3f, 100))
        assertFalse(z.giveUp(2499))
        assertTrue(z.giveUp(2500))
        assertFalse(z.giveUp(2600))
        assertFalse(z.wanted(2f, 3900))
        assertTrue(z.wanted(2f, 4000))
    }

    @Test fun hisOwnZoomWins() {
        val z = AutoZoom()
        assertTrue(z.wanted(2f, 0))
        z.pinched()
        assertFalse(z.giveUp(9000))
        assertFalse(z.wanted(2f, 20_000))
    }

    @Test fun aRatioThatChangesNothingIsIgnored() = assertFalse(AutoZoom().wanted(1f, 0))
}
