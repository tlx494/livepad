package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.SyncOp
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.Selection
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.XY
import com.danielodea.livepad.protocol.Option
import com.danielodea.livepad.protocol.Round
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SendRuleTest {
    @Test fun onlyWithSomebodyToSendTo() {
        assertTrue(SendRule.shown(home = true, review = false, connected = true, agent = true))
        assertFalse(SendRule.shown(home = true, review = false, connected = true, agent = false))
        assertFalse("an old yes, from before the computer went away", SendRule.shown(home = true, review = false, connected = false, agent = true))
    }

    @Test fun anOlderComputerKeepsIt() {
        assertTrue(SendRule.shown(home = true, review = false, connected = true, agent = null))
        assertTrue(SendRule.shown(home = true, review = false, connected = false, agent = null))
    }

    @Test fun neverOnAPictureToLookAtOrAwayFromHome() {
        assertFalse(SendRule.shown(home = true, review = true, connected = true, agent = true))
        assertFalse(SendRule.shown(home = false, review = false, connected = true, agent = null))
    }

    /** The server sends the whole `state` again when a session comes or goes: only the field is new to him. */
    @Test fun aSessionThatComesOrGoesChangesNothingElse() {
        fun line(id: String) = Stroke(id, "p1", "pen", "#000000", 3.0, listOf(Point(0.0, 0.0, 1.0, 0)))
        val sel = Selection("x", "p1", listOf(XY(0.0, 0.0), XY(1.0, 0.0), XY(0.0, 1.0)), 0, 1)
        val round = Round("r1", "p1", "live", 1, listOf(Option("o1", "r1", 0, "ready", "a.png"), Option("o2", "r1", 1, "pending")))
        val there = SessionState(id = "s", pages = listOf(Page("p1", 0.7), Page("p2", 0.7)), currentPageId = "p1", strokes = listOf(line("a")),
            selections = listOf(sel), rounds = listOf(round), live = true, agentConnected = false)
        // one line was made since and is still on its way
        val mine = Design(SessionReducer.applyOp(there, StrokeAdd(line("b"))), 1, 1, null, there = true, pending = listOf(SyncOp("op1", 2, StrokeAdd(line("b")))))

        val after = SyncRules.joined(mine, there.copy(agentConnected = true))

        assertEquals(true, after.agentConnected)
        assertEquals(mine.state, after.copy(agentConnected = false))
        assertEquals(StripSlots.compute(mine.state), StripSlots.compute(after))
        assertEquals(SessionReducer.newestSelection(mine.state, "p1"), SessionReducer.newestSelection(after, "p1"))
        // the view of the page (ui/InkCanvasView.kt) starts over only for another page or another shape
        fun shape(s: SessionState) = s.pages.first { it.id == s.currentPageId }.let { it.id to it.aspect }
        assertEquals(shape(mine.state), shape(after))
    }
}
