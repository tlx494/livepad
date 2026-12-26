package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import org.junit.Assert.assertEquals
import org.junit.Test

class ClearPageTest {
    @Test fun idsOfEveryStrokeOnThatPage() {
        fun st(id: String, page: String) = Stroke(id, page, "pen", "#000000", 2.0, emptyList())
        val state = SessionState(
            id = "s", title = "t", rev = 1, pages = listOf(Page("p1", 0.75), Page("p2", 0.75)), currentPageId = "p1",
            strokes = listOf(st("a", "p1"), st("b", "p2"), st("c", "p1")),
        )
        assertEquals(listOf("a", "c"), ClearPage.strokeIds(state, "p1"))
    }
}

class PageThumbKeyTest {
    private fun st(id: String, page: String) = com.danielodea.livepad.protocol.Stroke(id, page, "pen", "#000000", 2.0, emptyList())
    private val base = com.danielodea.livepad.protocol.SessionState(
        id = "s", pages = listOf(com.danielodea.livepad.protocol.Page("p1", 0.75), com.danielodea.livepad.protocol.Page("p2", 0.75)),
        currentPageId = "p1", strokes = listOf(st("a", "p1"), st("b", "p2")),
    )

    @org.junit.Test fun changesOnlyWhenThatPageChanges() {
        val k1 = PageThumbKey.of(base, "p1")
        org.junit.Assert.assertEquals(k1, PageThumbKey.of(base.copy(strokes = base.strokes + st("c", "p2")), "p1"))
        org.junit.Assert.assertNotEquals(k1, PageThumbKey.of(base.copy(strokes = base.strokes + st("c", "p1")), "p1"))
        org.junit.Assert.assertNotEquals(k1, PageThumbKey.of(base.copy(strokes = base.strokes.drop(1)), "p1"))
        val picked = base.copy(pages = listOf(base.pages[0].copy(underlay = com.danielodea.livepad.protocol.Underlay("o", 0.5)), base.pages[1]))
        org.junit.Assert.assertNotEquals(k1, PageThumbKey.of(picked, "p1"))
    }
}
