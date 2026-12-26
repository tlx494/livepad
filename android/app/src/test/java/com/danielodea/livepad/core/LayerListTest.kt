package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.InkLayer
import com.danielodea.livepad.protocol.LayerShow
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.Underlay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LayerListTest {
    private fun s(id: String, layer: String) = Stroke(id, "pg_1", "pen", "#000000", 3.0, listOf(Point(0.0, 0.0, 1.0, 1)), layerId = layer)
    private val st = SessionState(
        "ses_1", pages = listOf(Page("pg_1", 0.75, underlay = Underlay("op_1", 1.0))), currentPageId = "pg_1",
        layers = listOf(InkLayer("ly_1_1", "pg_1", 1, 0, 10), InkLayer("ly_1_2", "pg_1", 2, 10, 20), InkLayer("ly_1_3", "pg_1", 3, 20)),
        strokes = listOf(s("a", "ly_1_1"), s("b", "ly_1_2")),
        images = listOf(PlacedImage("im_1", "pg_1", "images/a.jpg", 0.0, 0.0, 1.0, 1.0, 0.0, 0, 0)),
    )

    @Test fun newestOnTopThenPicturesThenThePickedOption() =
        assertEquals(listOf("ly_1_3", "ly_1_2", "ly_1_1", "im_1", "picture"), LayerList.rows(st, "pg_1").map { it.id })

    @Test fun clearOldInkHidesAllOfItAndThenBringsItBack() {
        val off = LayerList.oldInk(st, "pg_1")!!
        assertEquals(setOf("ly_1_1", "ly_1_2"), off.ids.toSet()); assertEquals(false, off.on)
        val hidden = SessionReducer.applyOp(st, LayerShow("pg_1", off.ids, false))
        assertEquals(emptyList<Stroke>(), Layers.shownInk(hidden, "pg_1").old)
        assertEquals(true, LayerList.oldInk(hidden, "pg_1")!!.on)
        // the pick is taken away: hidden ink can still come back
        val bare = hidden.copy(pages = listOf(Page("pg_1", 0.75)))
        assertEquals(true, LayerList.oldInk(bare, "pg_1")!!.on)
        assertNull("with no picture showing no ink is old", LayerList.oldInk(st.copy(pages = listOf(Page("pg_1", 0.75))), "pg_1"))
    }
}
