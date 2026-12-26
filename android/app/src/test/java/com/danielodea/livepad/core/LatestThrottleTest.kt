package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LatestThrottleTest {
    @Test fun sendsFirstThenAtMostOncePerIntervalAndFlushesLatest() {
        val t = LatestThrottle<Float>(intervalMs = 100)
        assertEquals(0.1f, t.offer(0.1f, 0))
        assertNull(t.offer(0.2f, 30))
        assertNull(t.offer(0.3f, 60))
        assertEquals(0.4f, t.offer(0.4f, 100))
        assertNull(t.offer(0.5f, 150))
        assertEquals(0.5f, t.flush())
        assertNull(t.flush())
    }

    @Test fun flushAfterSentValueIsNothing() {
        val t = LatestThrottle<Float>(intervalMs = 100)
        t.offer(0.1f, 0)
        assertNull(t.flush())
    }
}
