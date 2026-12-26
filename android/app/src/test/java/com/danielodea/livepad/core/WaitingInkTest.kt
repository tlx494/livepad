package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Test

/** Round 4 X: a line undone within three seconds of drawing it stayed on the page. */
class WaitingInkTest {
    private val ink = WaitingInk<String>()

    @Test fun drawnUntilThePageHasIt() {
        ink.page(setOf(), 0)
        ink.finished("a", "A", 100)
        assertEquals(listOf("A"), ink.waiting())
        ink.page(setOf("a"), 150)
        assertEquals(emptyList<String>(), ink.waiting())
    }

    /** The usual order: the page has the stroke on pen up, ink hands its own back a frame later. */
    @Test fun notWaitingWhenThePageHadItFirst() {
        ink.page(setOf("a"), 100)
        ink.finished("a", "A", 116)
        assertEquals(emptyList<String>(), ink.waiting())
        ink.page(setOf(), 900) // undo
        assertEquals(emptyList<String>(), ink.waiting())
    }

    @Test fun undoneBeforeInkHandsItBack() {
        ink.page(setOf("a"), 100)
        ink.page(setOf(), 110)
        ink.finished("a", "A", 116)
        assertEquals(emptyList<String>(), ink.waiting())
    }

    @Test fun oneThatNeverArrivesGoesAfterThreeSeconds() {
        ink.finished("a", "A", 100)
        ink.page(setOf(), 3000)
        assertEquals(listOf("A"), ink.waiting())
        ink.page(setOf(), 3101)
        assertEquals(emptyList<String>(), ink.waiting())
    }
}
