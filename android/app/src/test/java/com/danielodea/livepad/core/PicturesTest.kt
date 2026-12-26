package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.PlacedImage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PicturesTest {
    private val im = PlacedImage("i", "p", "images/a.jpg", 500.0, 400.0, 200.0, 100.0, 0.0, 0, 0)

    @Test fun aNewOneIsHalfThePageInItsOwnProportions() {
        assertEquals(500.0 to 250.0, Pictures.firstSize(4000, 2000, 1333.0))
        val tall = Pictures.firstSize(1000, 4000, 1000.0)
        assertEquals(500.0, tall.second, 0.1)
    }

    @Test fun theCornerAcrossStaysPut() {
        val far = Pictures.corner(im, Pictures.Corner.NW)
        val big = Pictures.resize(im, Pictures.Corner.SE, 800.0, 550.0)
        assertEquals(far.first, Pictures.corner(big, Pictures.Corner.NW).first, 0.2)
        assertEquals(far.second, Pictures.corner(big, Pictures.Corner.NW).second, 0.2)
        assertEquals(2.0, big.w / big.h, 0.01)
        assertTrue(Pictures.resize(im, Pictures.Corner.SE, -900.0, -900.0).h >= Pictures.MIN_SIDE - 0.1)
    }

    @Test fun twoFingersMoveResizeAndTurnAtOnce() {
        val twice = Pictures.pinch(im, 450.0 to 400.0, 550.0 to 400.0, 400.0 to 400.0, 600.0 to 400.0)
        assertEquals(400.0, twice.w, 0.1)
        assertEquals(500.0, twice.x, 0.1)
        val quarter = Pictures.pinch(im, 450.0 to 400.0, 550.0 to 400.0, 500.0 to 350.0, 500.0 to 450.0)
        assertEquals(90.0, quarter.rot, 0.01)
        val moved = Pictures.pinch(im, 450.0 to 400.0, 550.0 to 400.0, 470.0 to 430.0, 570.0 to 430.0)
        assertEquals(520.0, moved.x, 0.1); assertEquals(430.0, moved.y, 0.1); assertEquals(0.0, moved.rot, 0.0)
    }

    @Test fun aTurnedPictureIsHitWhereItIsSeen() {
        val up = im.copy(rot = 90.0)
        assertNull(Pictures.at(listOf(up), 590.0, 400.0))
        assertEquals(up, Pictures.at(listOf(up), 500.0, 490.0))
    }

    @Test fun aStepUpPassesOneNeighbour() {
        val pile = listOf(im.copy(id = "a", z = 0), im.copy(id = "b", z = 1), im.copy(id = "c", z = 2))
        fun after(id: String, dir: Int): List<String> {
            val ch = Pictures.step(pile, id, dir).associateBy { it.id }
            return pile.map { ch[it.id] ?: it }.sortedBy { it.z }.map { it.id }
        }
        assertEquals(listOf("b", "a", "c"), after("a", 1))
        assertEquals(listOf("a", "c", "b"), after("c", -1))
        assertTrue(Pictures.step(pile, "c", 1).isEmpty())
    }

    @Test fun onlyWhatChangedIsSaid() {
        assertNull(Pictures.change(im, im))
        val u = Pictures.change(im, im.copy(x = 3.0))!!
        assertEquals(3.0, u.x!!, 0.0); assertNull(u.y); assertNull(u.rot)
    }
}
