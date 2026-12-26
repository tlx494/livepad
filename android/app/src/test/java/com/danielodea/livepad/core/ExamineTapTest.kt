package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Selection
import com.danielodea.livepad.protocol.XY
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ExamineTapTest {
    private val sel = Selection("sel1", "p", listOf(XY(100.0, 100.0), XY(300.0, 100.0), XY(300.0, 300.0), XY(100.0, 300.0)), 0, 1)

    @Test fun tapOutsideRemoves() {
        assertEquals("sel1", ExamineTap.selectionToRemove(listOf(XY(500.0, 500.0), XY(502.0, 501.0)), sel))
    }

    @Test fun tapInsideKeeps() {
        assertNull(ExamineTap.selectionToRemove(listOf(XY(200.0, 200.0)), sel))
    }

    @Test fun aDragIsNotATap() {
        assertNull(ExamineTap.selectionToRemove(listOf(XY(500.0, 500.0), XY(560.0, 500.0)), sel))
    }

    @Test fun nothingToRemove() {
        assertNull(ExamineTap.selectionToRemove(listOf(XY(500.0, 500.0)), null))
    }
}
