package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDateTime

class ExportNameTest {
    private val at = LocalDateTime.of(2026, 12, 11, 9, 5, 7)

    @Test fun slugTitlePageLayersTime() {
        assertEquals("LivePad-Lighthouse-logo-p2-20261211-090507.png", ExportName.of("Lighthouse logo!", 2, "all", at))
        assertEquals("LivePad-Lighthouse-logo-p2-ink-20261211-090507.png", ExportName.of("Lighthouse logo!", 2, "ink", at))
        assertEquals("LivePad-p1-image-20261211-090507.png", ExportName.of("  ", 1, "image", at))
    }

    @Test fun longTitlesAreCut() {
        val n = ExportName.of("a".repeat(100), 1, "all", at)
        assertEquals("LivePad-" + "a".repeat(40) + "-p1-20261211-090507.png", n)
    }
}
