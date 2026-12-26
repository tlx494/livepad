package com.danielodea.livepad

import org.junit.Assert.assertEquals
import org.junit.Test

class ToolStateTest {
    private val pens = listOf("#1C1C1E", "#FF3B30", "#0040DD")
    private val yellow = "#FFD60A"

    /** Seen on a first drawing: the highlighter's button showed yellow and its ink was black. */
    @Test fun theHighlighterKeepsItsOwnColourWhateverThePenColour() {
        for (i in pens.indices) assertEquals(yellow, ToolState(ToolKind.HIGHLIGHTER, i).inkColor(pens, yellow))
    }

    @Test fun thePenDrawsInThePickedColour() {
        assertEquals("#FF3B30", ToolState(ToolKind.PEN, 1).inkColor(pens, yellow))
    }

    @Test fun examineFallsBackToThePenWithNoComputer() {
        assertEquals(ToolKind.PEN, ToolState(ToolKind.EXAMINE).usable(paired = false).tool)
        assertEquals(ToolKind.EXAMINE, ToolState(ToolKind.EXAMINE).usable(paired = true).tool)
        assertEquals(ToolKind.ERASER, ToolState(ToolKind.ERASER).usable(paired = false).tool)
    }

    /** Round 4 X: picking a width with the eraser in hand changed nothing you could see. */
    @Test fun pickingAColourOrAWidthPutsThePenInHand() {
        assertEquals(ToolState(ToolKind.PEN, 0, 2f), ToolState(ToolKind.ERASER).withWidth(2f))
        assertEquals(ToolState(ToolKind.PEN, 3, 1f), ToolState(ToolKind.EXAMINE).withColor(3))
        assertEquals(ToolKind.HIGHLIGHTER, ToolState(ToolKind.HIGHLIGHTER).withWidth(0f).tool)
    }
}
