package com.danielodea.livepad.ui.theme

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertTrue
import org.junit.Test

/** Acceptance 5 of round 2 N: contrast of the Native tokens, both themes (`docs/design-native.md`). */
class ThemeContrastTest {
    private fun check(name: String, ratio: Double, min: Double) =
        assertTrue("$name is ${"%.2f".format(ratio)}:1, needs $min:1", ratio >= min)

    @Test fun knownRatios() {
        check("black on white", Contrast.ratio(0xFF000000, 0xFFFFFFFF), 20.9)
        assertTrue(Contrast.ratio(0xFFFFFFFF, 0xFFFFFFFF) < 1.01)
    }

    @Test fun lightAndDarkMeetTheirMinimums() {
        for (c in listOf(LpPalette.Light, LpPalette.Dark)) {
            val t = if (c.isDark) "dark" else "light"
            for ((sname, s) in listOf("surface" to c.surface, "surface2" to c.surface2)) {
                check("$t text on $sname", Contrast.ratio(c.text, s), 4.5)
                check("$t dim text on $sname", Contrast.ratio(c.textDim, s), 3.0)
                check("$t warn on $sname", Contrast.ratio(c.warn, s), 4.5)
            }
            // the strip sits on surface
            check("$t accent on the strip", Contrast.ratio(c.accent, c.surface), 3.0)
            check("$t tally on the strip", Contrast.ratio(c.tally, c.surface), 3.0)
            check("$t ok dot on surface", Contrast.ratio(c.ok, c.surface), 3.0)
            check("$t on-accent icon", Contrast.ratio(c.onAccent, c.accent), 3.0)
            check("$t accent on the pill", Contrast.ratio(c.accent, c.surface2), 3.0)
        }
    }

    @Test fun tallyIsNotTheAccentNorAnInk() {
        for (c in listOf(LpPalette.Light, LpPalette.Dark)) {
            assertTrue(c.tally != c.accent)
            val inks = LP.penColors + LP.HIGHLIGHTER_COLOR
            assertTrue(inks.none { Contrast.parse(it) == Contrast.argb(c.tally) })
        }
    }

    /** Scribble (round 8 U) draws in the pen's colour on the panel, not on the white page. */
    @Test fun everyPenColourShowsOnThePanel() {
        for (c in listOf(LpPalette.Light, LpPalette.Dark)) for (hex in LP.penColors)
            check("$hex on ${if (c.isDark) "dark" else "light"}", Contrast.ratio(Contrast.seen(hex, c.surface, c.text), c.surface), 3.0)
        // black ink is the text's own light in the dark, and every colour stays itself on white
        assertTrue(Contrast.seen(LP.penColors[0], LpPalette.Dark.surface, LpPalette.Dark.text) == LpPalette.Dark.text)
        for (hex in LP.penColors) assertTrue(Contrast.argb(Contrast.seen(hex, LpPalette.Light.surface, LpPalette.Light.text)) == Contrast.parse(hex))
    }

    /** The dot in the tool row and the swatches: an ink near the panel's own colour gets a ring that shows. */
    @Test fun anInkCloseToThePanelGetsARing() {
        val white = Color(0xFFFFFFFF)
        fun ringed(ink: Color, c: LpColors, panel: Color) = Contrast.edge(ink, panel, c.textDim, c.line) == c.textDim
        val black = Color(Contrast.parse(LP.penColors[0]))
        for (c in listOf(LpPalette.Light, LpPalette.Dark)) for (panel in listOf(c.surface, c.surface2)) {
            check("ring on ${if (c.isDark) "dark" else "light"}", Contrast.ratio(c.textDim, panel), 3.0)
            assertTrue("black", ringed(black, c, panel) == c.isDark)
            assertTrue("white", ringed(white, c, panel) == !c.isDark)
            // whatever the ink, the ink or its ring stands out
            for (hex in LP.penColors + LP.HIGHLIGHTER_COLOR) {
                val ink = Color(Contrast.parse(hex))
                assertTrue(hex, ringed(ink, c, panel) || Contrast.ratio(ink, panel) >= 3.0)
            }
        }
    }
}
