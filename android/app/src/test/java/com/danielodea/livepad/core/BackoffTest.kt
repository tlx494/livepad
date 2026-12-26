package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Test

class BackoffTest {
    @Test fun doublesUpToCapThenResets() {
        val b = Backoff(baseMs = 500, maxMs = 4000, jitter = 0.0)
        assertEquals(listOf(500L, 1000L, 2000L, 4000L, 4000L), List(5) { b.next() })
        b.reset()
        assertEquals(500L, b.next())
    }

    @Test fun jitterStaysInRange() {
        val b = Backoff(baseMs = 1000, maxMs = 1000, jitter = 0.2, random = { 1.0 })
        assertEquals(1200L, b.next())
    }
}
