package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.XY
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LassoTest {
    private val square = listOf(XY(0.0, 0.0), XY(100.0, 0.0), XY(100.0, 100.0), XY(0.0, 100.0))

    @Test fun areaOfSquare() = assertEquals(10000.0, Lasso.area(square), 1e-9)

    @Test fun containsInsideNotOutside() {
        assertTrue(Lasso.contains(square, 50.0, 50.0))
        assertFalse(Lasso.contains(square, 150.0, 50.0))
    }

    @Test fun simplifyDropsCollinearPoints() {
        val line = (0..100).map { XY(it.toDouble(), 0.0) } + XY(100.0, 100.0) + XY(0.0, 100.0)
        val out = Lasso.simplify(line, tolerance = 0.5)
        assertEquals(4, out.size)
    }

    @Test fun buildRejectsTinyOrDegenerate() {
        assertNull(Lasso.build(listOf(XY(0.0, 0.0), XY(1.0, 1.0)), 0, 1))
        assertNull(Lasso.build(listOf(XY(0.0, 0.0), XY(1.0, 0.0), XY(1.0, 1.0)), 0, 1)) // area 0.5 below min
    }

    @Test fun buildClosesAndDropsDuplicateEnd() {
        val pts = square + XY(0.5, 0.5)
        val poly = Lasso.build(pts, 0, 1)
        assertNotNull(poly)
        assertEquals(4, poly!!.size)
    }

    @Test fun circleKeepsShape() {
        val circle = (0 until 200).map {
            val a = it * 2 * Math.PI / 200
            XY(500 + 100 * Math.cos(a), 500 + 100 * Math.sin(a))
        }
        val poly = Lasso.build(circle, 0, 1)!!
        assertTrue(poly.size in 8..64)
        assertEquals(Math.PI * 100 * 100, Lasso.area(poly), 800.0)
        assertTrue(Lasso.contains(poly, 500.0, 500.0))
    }

    @Test fun boundsOfPolygon() {
        assertEquals(listOf(0.0, 0.0, 100.0, 100.0), Lasso.bounds(square))
    }
}
