package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GalleryTest {
    private val study = Home("cmp_1", "k1", "Study")
    private fun d(id: String, changed: Long, project: String? = null, home: Home? = null, deleted: Long? = null) =
        DesignMeta(id, "t$id", project, changed, changed, 1, home, deletedAt = deleted)

    @Test fun projectsComeInTheOrderOfTheirNewestDesign() {
        val g = Gallery.groups(listOf(d("a", 10, "market"), d("b", 50, "metro"), d("c", 30, "market"), d("d", 40), d("e", 20, "metro"), d("x", 99, deleted = 5)))
        assertEquals(listOf("metro", null, "market"), g.map { it.project })
        assertEquals(listOf("b", "e"), g[0].designs.map { it.id })
        assertEquals(listOf("c", "a"), g[2].designs.map { it.id })
    }

    @Test fun everyWordOfTheSearchIsInTheTitleOrTheProject() {
        val x = d("a", 1, "Shop").copy(title = "Checkout, three steps")
        assertTrue(Gallery.matches(x, "shop check"))
        assertTrue(Gallery.matches(x, "  "))
        assertFalse(Gallery.matches(x, "shop cabin"))
    }

    @Test fun projectNamesForMoveAreSortedAndUnique() {
        assertEquals(listOf("market", "metro"), Gallery.projects(listOf(d("a", 1, "metro"), d("b", 2, "market"), d("c", 3, "metro"), d("d", 4), d("e", 5, "old", deleted = 1))))
    }

    @Test fun homesAreShownOnlyWhenThereIsMoreThanOne() {
        assertFalse(Gallery.showsHomes(listOf(d("a", 1), d("b", 2))))
        assertFalse("a new address or name is the same computer", Gallery.showsHomes(listOf(d("a", 1, home = study), d("b", 2, home = study.copy(name = "Den", key = "k2")))))
        assertTrue(Gallery.showsHomes(listOf(d("a", 1, home = study), d("b", 2))))
        assertTrue(Gallery.showsHomes(listOf(d("a", 1, home = study), d("b", 2, home = Home("cmp_2", "k9", "Den")))))
        assertFalse(Gallery.showsHomes(listOf(d("a", 1, home = study), d("b", 2, deleted = 3))))
    }

    @Test fun theOpenDesignIsDeletedLast() = assertEquals(listOf("a", "c", "b"), Gallery.deleteOrder(listOf("a", "b", "c"), "b"))

    @Test fun trashCountsWholeDays() {
        val day = 86_400_000L
        assertEquals(30, Designs.daysLeft(0, 1))
        assertEquals(1, Designs.daysLeft(0, 30 * day - 1))
        assertEquals(0, Designs.daysLeft(0, 31 * day))
    }
}

class OldInkTest {
    private fun m(any: Boolean = true, anim: Boolean = true, down: Boolean = false, since: Long = 5000, front: Boolean = true) = OldInk.mode(any, anim, down, since, front)

    @Test fun breathesOnlyWhenNothingElseGoesOn() {
        assertEquals(OldInk.Mode.BREATHE, m())
        assertEquals(OldInk.Mode.HOLD, m(down = true))
        assertEquals(OldInk.Mode.HOLD, m(since = 999))
        assertEquals(OldInk.Mode.HOLD, m(front = false))
        assertEquals(OldInk.Mode.STILL, m(anim = false, down = true))
        assertEquals(OldInk.Mode.OFF, m(any = false))
    }
}
