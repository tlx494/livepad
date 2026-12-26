package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Test

class ViewportTest {
    @Test fun pageHeightFromAspect() = assertEquals(1250.0, Viewport.pageHeight(0.8), 1e-9)

    @Test fun fitCentresPageInView() {
        // page 1000 x 1250 into 500 x 1000 view: scale min(500/1000, 1000/1250)=0.5, height 625, ty=(1000-625)/2
        val v = Viewport.fit(viewW = 500f, viewH = 1000f, aspect = 0.8, margin = 0f)
        assertEquals(0.5, v.scale, 1e-9)
        assertEquals(0.0, v.tx, 1e-9)
        assertEquals(187.5, v.ty, 1e-9)
    }

    @Test fun roundTripScreenPage() {
        val v = Viewport(scale = 2.0, tx = 10.0, ty = -20.0)
        val (sx, sy) = v.pageToScreen(100.0, 50.0)
        assertEquals(210.0, sx, 1e-9); assertEquals(80.0, sy, 1e-9)
        val (px, py) = v.screenToPage(sx, sy)
        assertEquals(100.0, px, 1e-9); assertEquals(50.0, py, 1e-9)
    }

    @Test fun zoomKeepsFocalPointFixed() {
        val v = Viewport(1.0, 0.0, 0.0)
        val z = v.zoomAbout(focusX = 300.0, focusY = 200.0, factor = 2.0)
        val before = v.screenToPage(300.0, 200.0)
        val after = z.screenToPage(300.0, 200.0)
        assertEquals(before.first, after.first, 1e-9)
        assertEquals(before.second, after.second, 1e-9)
        assertEquals(2.0, z.scale, 1e-9)
    }

    @Test fun zoomIsClamped() {
        val v = Viewport(1.0, 0.0, 0.0)
        assertEquals(Viewport.MAX_SCALE_FACTOR * 1.0, v.zoomAbout(0.0, 0.0, 1000.0, base = 1.0).scale, 1e-9)
        assertEquals(Viewport.MIN_SCALE_FACTOR * 1.0, v.zoomAbout(0.0, 0.0, 0.0001, base = 1.0).scale, 1e-9)
    }

    @Test fun panMoves() {
        val v = Viewport(1.5, 0.0, 0.0).panBy(10.0, -5.0)
        assertEquals(10.0, v.tx, 1e-9); assertEquals(-5.0, v.ty, 1e-9)
    }

    @Test fun lengthConversion() {
        val v = Viewport(0.5, 0.0, 0.0)
        assertEquals(20.0, v.screenLenToPage(10.0), 1e-9)
    }

    @Test fun thePageKeepsClearOfThePanel() {
        val under = Viewport.fit(1000f, 2000f, 0.5, 16f, Cover(bottom = 800))
        assertEquals(Viewport.fit(1000f, 1200f, 0.5, 16f), under)
        val beside = Viewport.fit(2000f, 1000f, 2.0, 16f, Cover(left = 500))
        assertEquals(500 + 16.0, beside.tx, 1e-6)
        assertEquals(2000 - 16.0, beside.pageToScreen(1000.0, 0.0).first, 1e-6)
        assertEquals(Viewport.fit(1000f, 2000f, 0.5, 16f), Viewport.fit(1000f, 2000f, 0.5, 16f, Cover()))
    }

    @Test fun aNewPageHasTheShapeOfWhatIsFree() {
        assertEquals(0.75, Cover(bottom = 1000).aspect(1500, 3000)!!, 1e-9)
        assertEquals(1.5, Cover(right = 500).aspect(2000, 1000)!!, 1e-9)
        assertEquals(null, Cover(bottom = 1000).aspect(1500, 900))
    }
}
