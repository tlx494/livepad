package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Test

class StripLayoutTest {
    @Test fun portraitUsesTopOrBottom() {
        assertEquals(Edge.BOTTOM, StripLayout.edge(1080, 2400, StripPrefs()))
        assertEquals(Edge.TOP, StripLayout.edge(1080, 2400, StripPrefs(portrait = Edge.TOP)))
    }

    @Test fun landscapeUsesLeftOrRight() {
        assertEquals(Edge.RIGHT, StripLayout.edge(2400, 1080, StripPrefs()))
        assertEquals(Edge.LEFT, StripLayout.edge(2400, 1080, StripPrefs(landscape = Edge.LEFT)))
    }

    @Test fun invalidPrefsFallBack() {
        // A vertical edge chosen for portrait is ignored.
        assertEquals(Edge.BOTTOM, StripLayout.edge(1080, 2400, StripPrefs(portrait = Edge.LEFT)))
        assertEquals(Edge.RIGHT, StripLayout.edge(2400, 1080, StripPrefs(landscape = Edge.TOP)))
    }

    @Test fun squareCountsAsPortrait() = assertEquals(Edge.BOTTOM, StripLayout.edge(1000, 1000, StripPrefs()))

    @Test fun thumbSizeFitsCountAlongEdge() {
        // (length - 5 gaps of 8) / 4, capped at max: 1000 -> 240 -> 200, 500 -> 115
        assertEquals(200, StripLayout.thumbSize(1000, count = 4, gap = 8, max = 200))
        assertEquals(115, StripLayout.thumbSize(500, count = 4, gap = 8, max = 200))
        assertEquals(200, StripLayout.thumbSize(500, count = 0, gap = 8, max = 200))
    }

    @Test fun isVertical() {
        assertEquals(true, Edge.LEFT.vertical)
        assertEquals(false, Edge.TOP.vertical)
    }
}
