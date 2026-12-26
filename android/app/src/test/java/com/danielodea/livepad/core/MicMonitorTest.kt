package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Test

class MicMonitorTest {
    private fun feed(m: MicMonitor, level: Double, fromMs: Long, toMs: Long, step: Long = 100): MicHint {
        var h = MicHint.NONE
        var t = fromMs
        while (t <= toMs) { h = m.onLevel(level, t); t += step }
        return h
    }

    @Test fun nearZeroForFiveSecondsMeansBlocked() {
        val m = MicMonitor()
        assertEquals(MicHint.NONE, feed(m, 0.0005, 0, 4800))
        assertEquals(MicHint.BLOCKED, feed(m, 0.0005, 4900, 5100))
    }

    @Test fun normalNoiseFloorIsFine() {
        val m = MicMonitor()
        assertEquals(MicHint.NONE, feed(m, 0.01, 0, 8000))
    }

    @Test fun loudSpeechClearsHints() {
        val m = MicMonitor()
        feed(m, 0.0005, 0, 6000)
        assertEquals(MicHint.NONE, m.onLevel(0.3, 6100))
    }

    @Test fun aPauseAfterHeardSoundIsFine() {
        val m = MicMonitor()
        feed(m, 0.05, 0, 1000)
        assertEquals(MicHint.NONE, feed(m, 0.0, 1100, 60_000))
    }

    @Test fun resetClears() {
        val m = MicMonitor()
        feed(m, 0.0005, 0, 6000)
        m.reset()
        assertEquals(MicHint.NONE, m.onLevel(0.0005, 6100))
    }
}
