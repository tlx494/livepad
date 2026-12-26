package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Test

class ToolPrefsTest {
    @Test fun roundTrips() {
        val p = ToolPrefs("HIGHLIGHTER", 3, 1.4f)
        assertEquals(p, ToolPrefs.decode(p.encode(), colors = 6, widths = 3))
    }

    @Test fun badValuesFallBack() {
        assertEquals(ToolPrefs("PEN", 0, 1f), ToolPrefs.decode("NOPE,9,-1", colors = 6, widths = 3))
        assertEquals(ToolPrefs("PEN", 0, 1f), ToolPrefs.decode(null, colors = 6, widths = 3))
        assertEquals(ToolPrefs("PEN", 0, 1f), ToolPrefs.decode("garbage", colors = 6, widths = 3))
    }

    @Test fun eraserIsRemembered() {
        assertEquals("ERASER", ToolPrefs.decode("ERASER,1,1", 6, 3).tool)
    }
}
