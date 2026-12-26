package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.ImageAdd
import com.danielodea.livepad.protocol.ImageRemove
import com.danielodea.livepad.protocol.ImageUpdate
import com.danielodea.livepad.protocol.InkLayer
import com.danielodea.livepad.protocol.LayerDelete
import com.danielodea.livepad.protocol.LayerMerge
import com.danielodea.livepad.protocol.LayerRestore
import com.danielodea.livepad.protocol.LayerShow
import com.danielodea.livepad.protocol.OptionPick
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.PageAdd
import com.danielodea.livepad.protocol.PageDelete
import com.danielodea.livepad.protocol.PageMove
import com.danielodea.livepad.protocol.PageRestore
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Slider
import com.danielodea.livepad.protocol.SliderValue
import com.danielodea.livepad.protocol.Steer
import com.danielodea.livepad.protocol.SteerChange
import com.danielodea.livepad.protocol.SteerLock
import com.danielodea.livepad.protocol.SteerMenuItem
import com.danielodea.livepad.protocol.SteerMsg
import com.danielodea.livepad.protocol.SteerRemove
import com.danielodea.livepad.protocol.SteerReset
import com.danielodea.livepad.protocol.SteerSet
import com.danielodea.livepad.protocol.SteerUse
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The cases of shared/test/round5.test.ts. */
class Round5ReducerTest {
    private val pg = "pg_1"
    private fun stroke(id: String, t: Long) = Stroke(id, pg, "pen", "#000000", 2.0, listOf(Point(1.0, 1.0, 0.5, t)))
    private fun image(id: String, z: Int = 1) = PlacedImage(id, pg, "refs/$id.png", 1.0, 2.0, 3.0, 4.0, 0.0, z, 1)
    private fun fresh() = SessionState(id = "ses", pages = listOf(Page(pg, 1.0)), currentPageId = pg)
    private fun SessionState.op(vararg ops: ClientMessage) = ops.fold(this) { s, o -> SessionReducer.applyOp(s, o) }
    private fun layer2() = InkLayer("ly_1_2", pg, 2, 20, roundId = "rd_o1")

    /** a is in the picture of the round at 20; b was drawn after that round; c after the pick */
    private fun picked() = fresh().op(
        StrokeAdd(stroke("a", 10)), StrokeAdd(stroke("b", 25)),
        OptionPick("o1", pageId = pg, layer = layer2()),
        StrokeAdd(stroke("c", 40)),
    )
    private fun freshIds(s: SessionState) = Layers.shownInk(s, pg).fresh.map { it.id }
    private fun oldIds(s: SessionState) = Layers.shownInk(s, pg).old.map { it.id }

    @Test fun onePageOneLayer() {
        assertEquals(listOf(InkLayer("ly_1_1", pg, 1, 0)), Layers.of(fresh(), pg))
    }

    @Test fun pickClosesTheLayerAndMovesWhatThePictureLacks() {
        val s = picked()
        assertEquals(listOf("ly_1_1" to 20L, "ly_1_2" to null), Layers.of(s, pg).map { it.id to it.t1 })
        assertEquals(listOf("a"), oldIds(s))
        assertEquals(listOf("b", "c"), freshIds(s))
        assertEquals(1.0, s.pages[0].underlay!!.opacity, 0.0)
    }

    @Test fun theServersLayerLandsOnOurOwnLine() {
        val s = picked().op(StrokeAdd(stroke("c", 40).copy(layerId = "ly_1_2")))
        assertEquals(listOf("ly_1_2"), s.strokes.filter { it.id == "c" }.map { it.layerId })
    }

    @Test fun nothingIsOldWithoutAPictureShowing() {
        assertEquals(listOf("a", "b", "c"), freshIds(picked().op(LayerShow(pg, listOf("picture"), false))))
        assertEquals(listOf("a", "b", "c"), freshIds(picked().op(OptionPick(null, pageId = pg))))
    }

    @Test fun hideAndShow() {
        val off = picked().op(LayerShow(pg, listOf("ly_1_1"), false))
        assertEquals(emptyList<String>(), oldIds(off))
        assertEquals(listOf("b", "c"), freshIds(off))
        assertEquals(listOf("a"), oldIds(off.op(LayerShow(pg, listOf("ly_1_1"), true))))
        assertEquals(emptyList<String>(), freshIds(picked().op(LayerShow(pg, listOf("ly_1_2"), false))))
    }

    @Test fun mergeAndRestore() {
        val s = picked()
        val first = Layers.of(s, pg).first()
        val m = s.op(LayerMerge(pg, "ly_1_1"))
        assertEquals(listOf("a", "b", "c"), freshIds(m))
        assertEquals(1, Layers.of(m, pg).size)
        val r = m.op(LayerRestore(first, listOf("a")))
        assertEquals(listOf("a"), oldIds(r))
        assertEquals(listOf("ly_1_1", "ly_1_2"), Layers.of(r, pg).map { it.id })
    }

    @Test fun deleteALayer() {
        val d = picked().op(LayerDelete(pg, "ly_1_1"))
        assertEquals(listOf("b", "c"), d.strokes.map { it.id })
        assertEquals(listOf("ly_1_2"), Layers.of(d, pg).map { it.id })
        val e = d.op(LayerDelete(pg, "ly_1_2"))
        assertTrue(e.strokes.isEmpty())
        assertEquals("ly_1_2", Layers.newest(e, pg).id)
    }

    @Test fun placedPictures() {
        var s = fresh().op(ImageAdd(image("im_2", 2)), ImageAdd(image("im_1", 1)), ImageAdd(image("im_1", 9)))
        assertEquals(listOf("im_1", "im_2"), Layers.shownImages(s, pg).map { it.id })
        s = s.op(ImageUpdate("im_1", x = 50.0, z = 5))
        assertEquals(listOf("im_2" to 1.0, "im_1" to 50.0), Layers.shownImages(s, pg).map { it.id to it.x })
        s = s.op(LayerShow(pg, listOf("im_2"), false))
        assertEquals(listOf("im_1"), Layers.shownImages(s, pg).map { it.id })
        s = s.op(ImageRemove("im_1"))
        assertEquals(listOf("im_2"), s.images!!.map { it.id })
        assertTrue(Designs.hasInk(s))
        assertNull(fresh().op(ImageAdd(image("im_1").copy(pageId = "pg_x"))).images)
    }

    private fun steered() = SessionReducer.apply(
        fresh(),
        SteerMsg(
            Steer(
                pg, SteerChange(80, false, 90),
                listOf(Slider("sl_1", "a", "b", 40, 40, false, false), Slider("sl_2", "c", "d", 60, 50, true, true)),
                listOf(SteerMenuItem("sl_3", "e", "f")),
            ),
        ),
    )
    private fun of(s: SessionState) = Steers.of(s, pg)!!

    @Test fun slidersSetResetLock() {
        var s = steered().op(SteerSet(pg, slider = SliderValue("sl_1", 90)))
        assertEquals(90 to true, of(s).sliders[0].let { it.value to it.touched })
        s = s.op(SteerReset(pg, "sl_1"))
        assertEquals(40 to false, of(s).sliders[0].let { it.value to it.touched })
        s = s.op(SteerSet(pg, change = 10), SteerLock(pg, "change", true))
        assertEquals(SteerChange(10, true, 90), of(s).change)
        assertEquals(90, of(s.op(SteerReset(pg, "change"))).change.value)
        assertEquals(SteerChange(20, false, 50), of(fresh().op(SteerSet(pg, change = 20))).change)
        assertEquals(SteerChange(50, false, 50), of(fresh().op(SteerSet(pg, change = 50))).change)
    }

    @Test fun slidersSwapWithTheMenuAndLockedOnesStay() {
        var s = steered().op(SteerUse(pg, "sl_3", "sl_2"))
        assertEquals(listOf("sl_1", "sl_2"), of(s).sliders.map { it.id })
        s = s.op(SteerUse(pg, "sl_3", "sl_1"))
        assertEquals(listOf("sl_3", "sl_2") to listOf("sl_1"), of(s).sliders.map { it.id } to of(s).menu.map { it.id })
        s = s.op(SteerUse(pg, "sl_1"), SteerRemove(pg, "sl_3"), SteerRemove(pg, "sl_2"))
        assertEquals(listOf("sl_2", "sl_1") to listOf("sl_3"), of(s).sliders.map { it.id } to of(s).menu.map { it.id })
    }

    @Test fun pageDeleteRestoreMove() {
        val s = picked().op(ImageAdd(image("im_1")), SteerSet(pg, change = 20), PageAdd(Page("pg_2", 1.0)))
        val content = SessionReducer.pageContent(s, pg)
        val d = s.op(PageDelete(pg))
        assertTrue(d.strokes.isEmpty() && d.images!!.isEmpty() && d.layers!!.isEmpty() && d.steers!!.isEmpty())
        assertEquals(1, d.op(PageRestore(pg)).pages.size)
        assertEquals(s.copy(currentPageId = "pg_2"), d.op(PageRestore(pg, content)))
        assertEquals(listOf("pg_2", pg), s.op(PageMove(pg, 9)).pages.map { it.id })
    }
}
