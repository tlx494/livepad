package com.danielodea.livepad.net

import com.danielodea.livepad.core.DesignMeta
import com.danielodea.livepad.core.Home
import com.danielodea.livepad.net.Adoption.Move
import org.junit.Assert.assertEquals
import org.junit.Test

class AdoptionTest {
    private val study = Home("cmp_1", "k1", "Study")
    private val den = Home("cmp_2", "k2", "Den")

    @Test fun theFirstComputerGetsThemAndAnyOtherAsks() {
        assertEquals(Move.GO, Adoption.move(3, Known(), study))
        assertEquals(Move.ASK, Adoption.move(3, Known(listOf(study)), den))
        assertEquals("made here while unpaired", Move.ASK, Adoption.move(1, Known(listOf(study)), study))
        assertEquals(Move.NOTHING, Adoption.move(0, Known(listOf(study)), den))
    }

    @Test fun onlyDesignsWorthAskingAboutAreAskedAbout() {
        fun d(id: String, empty: Boolean = false, home: Home? = null, deleted: Long? = null) = DesignMeta(id, id, null, 1, 1, 1, home, deletedAt = deleted, empty = empty)
        val all = listOf(d("a"), d("blank", empty = true), d("gone", deleted = 2), d("theirs", home = study), d("kept"))
        assertEquals(listOf("a"), Adoption.loose(all, Known(kept = listOf("kept"))).map { it.id })
    }
}
