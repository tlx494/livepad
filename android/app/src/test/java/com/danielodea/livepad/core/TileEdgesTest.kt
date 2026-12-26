package com.danielodea.livepad.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Round 8 (Z2): what shows beside a picture that does not fill its tile. The same rule as web/test/tile.test.ts. */
class TileEdgesTest {
    private val n = 8
    private val white = 0xFFFFFFFF.toInt()

    private fun tile(edge: Int, inside: Int = 0xFF0A0A0A.toInt()): (Int, Int) -> Int =
        { x, y -> if (x == 0 || y == 0 || x == n - 1 || y == n - 1) edge else inside }

    @Test fun aSketchHasPaperAtItsEdgesAlsoWhereAFewLinesRunOff() {
        assertTrue(paperEdges(n, n, tile(white)))
        assertTrue(paperEdges(n, n) { x, y -> if (x == 0 && y in 2..5) 0xFF5A5A5A.toInt() else tile(white)(x, y) })
    }

    @Test fun aPictureHasNonePaleOnesToo() {
        assertFalse(paperEdges(n, n, tile(0xFF1E1E3C.toInt(), white)))
        assertFalse(paperEdges(n, n, tile(0xFFF4F3F0.toInt())))
        assertFalse(paperEdges(n, n, tile(0xFFFFFAE1.toInt())))
    }
}
