package com.danielodea.livepad.ui.local

import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import org.junit.Assert.assertEquals
import org.junit.Test

class PopoverPlaceTest {
    /** Round 4 X: in landscape the mic's popover lay over the options beside it. */
    @Test fun endAlignedStaysLeftOfWhatIsBesideItsAnchor() {
        val p = place(IntRect(1500, 800, 1650, 950), IntSize(2000, 1000), IntSize(700, 300), gap = 8, margin = 10, alignEnd = true)
        assertEquals(1650 - 700, p.x)
    }

    private val window = IntSize(1000, 2000)

    @Test fun sitsAboveAControlNearTheBottom() {
        assertEquals(IntOffset(350, 1592), place(IntRect(450, 1800, 550, 1900), window, IntSize(300, 200), gap = 8, margin = 10))
    }

    @Test fun sitsBelowAControlInTheTopBar() {
        assertEquals(IntOffset(350, 158), place(IntRect(450, 50, 550, 150), window, IntSize(300, 200), gap = 8, margin = 10))
    }

    @Test fun staysInsideTheWindowAtTheEdges() {
        assertEquals(690, place(IntRect(940, 1800, 1000, 1900), window, IntSize(300, 200), gap = 8, margin = 10).x)
        assertEquals(10, place(IntRect(0, 1800, 60, 1900), window, IntSize(300, 200), gap = 8, margin = 10).x)
    }

    @Test fun inAShortWindowItTakesTheRoomierSideAndStaysOnScreen() {
        val p = place(IntRect(400, 110, 500, 210), IntSize(1000, 300), IntSize(300, 150), gap = 8, margin = 10)
        assertEquals(10, p.y)
    }
}
