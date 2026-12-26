package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Slider
import com.danielodea.livepad.protocol.Steer
import com.danielodea.livepad.protocol.SteerChange
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SteerRowTest {
    private fun sl(id: String, low: String = "low $id", touched: Boolean = false, locked: Boolean = false, value: Int = 50) =
        Slider(id, low, "high $id", value, 50, touched, locked)
    private fun steer(vararg s: Slider) = Steer("p1", SteerChange(50, false, 50), s.toList(), emptyList())

    @Test fun aNewNameWaitsWhileHisFingerIsOnTheRow() {
        val was = steer(sl("a"), sl("b"))
        val now = steer(sl("a", value = 70), sl("c"))
        // the rows stay, what they know of the AI's values comes through
        assertEquals(listOf("a" to 70, "b" to 50), SteerRow.shown(was, now, busy = true).sliders.map { it.id to it.value })
        assertEquals(now, SteerRow.shown(was, now, busy = false))
    }

    @Test fun anotherPageIsNeverHeldBack() {
        val other = steer(sl("z")).copy(pageId = "p2")
        assertEquals(other, SteerRow.shown(steer(sl("a")), other, busy = true))
        assertEquals(other, SteerRow.shown(null, other, busy = true))
    }

    @Test fun movingAHandleIsNotANewName() {
        val was = steer(sl("a"))
        val now = steer(sl("a", value = 90, touched = true, locked = true))
        assertEquals(now, SteerRow.shown(was, now, busy = true))
    }

    @Test fun aFullRowGivesUpTheLastOneHeHasNotTouched() {
        assertEquals(SteerRow.Room(false, null), SteerRow.room(listOf(sl("a"), sl("b"))))
        val five = listOf(sl("a"), sl("b"), sl("c"), sl("d", touched = true), sl("e", locked = true))
        assertEquals(SteerRow.Room(true, "c"), SteerRow.room(five))
        assertEquals("d", SteerRow.room(five.map { it.copy(touched = true) }).replace)
        assertNull(SteerRow.room(five.map { it.copy(locked = true) }).replace)
    }

    @Test fun theHandleFollowsTheFinger() {
        // a track of 200 px from 20 to 220
        assertEquals(50, SteerRow.valueAt(120f, 20f, 200f))
        assertEquals(0, SteerRow.valueAt(-40f, 20f, 200f))
        assertEquals(100, SteerRow.valueAt(900f, 20f, 200f))
        assertEquals(0, SteerRow.valueAt(5f, 20f, 0f))
    }

    @Test fun wordsBeginWithACapital() = assertEquals(listOf("Calm", "70s poster", ""), listOf("calm", "70s poster", "").map(SteerRow::word))

    @Test fun theMarkHidesUnderTheHandle() {
        assertEquals(false, SteerRow.marked(sl("a", value = 52)))
        assertEquals(true, SteerRow.marked(sl("a", value = 60)))
    }
}

class StripSayTest {
    private fun state(live: Boolean = true, pictures: Boolean? = null, gpu: String? = null, vararg options: String) =
        com.danielodea.livepad.core.LocalSession.fresh(0.75).let { s ->
            val o = options.mapIndexed { i, st -> com.danielodea.livepad.protocol.Option("o$i", "r", i, st, image = "g$i.jpg".takeIf { st == "ready" }) }
            s.copy(live = live, picturesAvailable = pictures, gpu = gpu ?: s.gpu,
                rounds = if (o.isEmpty()) emptyList() else listOf(com.danielodea.livepad.protocol.Round("r", s.currentPageId, "live", 1, o)))
        }

    @Test fun oneLineSaysWhyThereAreNoOptions() {
        assertEquals(StripSay.NO_GENERATOR, StripSay.of(state(pictures = false), connected = true, any = true, seen = true))
        assertEquals(StripSay.LIVE_OFF, StripSay.of(state(live = false), connected = true, any = false, seen = false))
        assertEquals(StripSay.FIRST, StripSay.of(state(), connected = true, any = false, seen = false))
        assertEquals(StripSay.OPTIONS, StripSay.of(state(), connected = true, any = true, seen = false))
    }

    @Test fun withTheComputerGoneNothingIsOnItsWay() {
        // a cold start: the round is known, its pictures are at the computer
        assertEquals(StripSay.OFFLINE, StripSay.of(state(), connected = false, any = true, seen = false))
        assertEquals(StripSay.OPTIONS, StripSay.of(state(), connected = false, any = true, seen = true))
        assertEquals(StripSay.OFFLINE, StripSay.of(state(), connected = false, any = false, seen = false))
    }

    @Test fun oneMoreNeedsAFinishedRoundWithRoom() {
        assertEquals(false, StripSlots.canAddOne(state()))
        assertEquals(true, StripSlots.canAddOne(state(options = arrayOf("ready", "ready", "failed"))))
        assertEquals(false, StripSlots.canAddOne(state(options = arrayOf("ready", "pending"))))
        assertEquals(false, StripSlots.canAddOne(state(options = arrayOf("failed"))))
        assertEquals(false, StripSlots.canAddOne(state(options = Array(8) { "ready" })))
    }
}
