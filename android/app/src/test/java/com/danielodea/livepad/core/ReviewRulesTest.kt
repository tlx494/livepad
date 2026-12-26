package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Budget
import com.danielodea.livepad.protocol.ClaudeStatus
import com.danielodea.livepad.protocol.Option
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.Round
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.Underlay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StripSlotsTest {
    private fun opt(id: String, round: String, slot: Int, status: String, image: String? = null) =
        Option(id, round, slot, status, image)

    private fun state(vararg rounds: Round) =
        SessionState(id = "s", pages = listOf(Page("p1", 1.0), Page("p2", 1.0)), currentPageId = "p1", rounds = rounds.toList())

    @Test fun showsNewestRoundOfCurrentPageBySlot() {
        val r1 = Round("r1", "p1", "live", 1, listOf(opt("a1", "r1", 1, "ready", "a1.png"), opt("a0", "r1", 0, "ready", "a0.png")))
        val r2 = Round("r2", "p2", "live", 2, listOf(opt("b0", "r2", 0, "ready", "b0.png")))
        val slots = StripSlots.compute(state(r1, r2))
        assertEquals(listOf("a0", "a1"), slots.map { it.option.id })
    }

    @Test fun pendingKeepsPreviousImageOfSameSlot() {
        val r1 = Round("r1", "p1", "live", 1, listOf(opt("a0", "r1", 0, "ready", "a0.png"), opt("a1", "r1", 1, "ready", "a1.png")))
        val r2 = Round("r2", "p1", "live", 2, listOf(opt("b0", "r2", 0, "pending"), opt("b1", "r2", 1, "ready", "b1.png")))
        val slots = StripSlots.compute(state(r1, r2))
        assertEquals("b0", slots[0].option.id)
        assertEquals("a0.png", slots[0].image)
        assertEquals("a0", slots[0].imageOptionId)
        assertTrue(slots[0].updating)
        assertEquals("b1.png", slots[1].image)
        assertFalse(slots[1].updating)
    }

    @Test fun failedAlsoKeepsPrevious() {
        val r1 = Round("r1", "p1", "live", 1, listOf(opt("a0", "r1", 0, "ready", "a0.png")))
        val r2 = Round("r2", "p1", "live", 2, listOf(opt("b0", "r2", 0, "failed")))
        assertEquals("a0.png", StripSlots.compute(state(r1, r2))[0].image)
    }

    /** Round 4 X: an option that failed over an older picture looked exactly like one that was still good. */
    @Test fun aFailedOptionOverAnOlderPictureIsMarked() {
        val r1 = Round("r1", "p1", "live", 1, listOf(opt("a0", "r1", 0, "ready", "a0.png"), opt("a1", "r1", 1, "ready", "a1.png")))
        val r2 = Round("r2", "p1", "live", 2, listOf(opt("b0", "r2", 0, "failed"), opt("b1", "r2", 1, "ready", "b1.png")))
        assertEquals(listOf(true, false), StripSlots.compute(state(r1, r2)).map { it.failed })
        assertFalse(StripSlots.roundFailed(state(r1, r2)))
    }

    @Test fun aRoundWithNothingInItFailed() {
        val r1 = Round("r1", "p1", "live", 1, listOf(opt("a0", "r1", 0, "ready", "a0.png")))
        val r2 = Round("r2", "p1", "live", 2, listOf(opt("b0", "r2", 0, "failed"), opt("b1", "r2", 1, "failed")))
        assertTrue(StripSlots.roundFailed(state(r1, r2)))
        assertFalse(StripSlots.roundFailed(state(r1)))
        assertFalse(StripSlots.roundFailed(state()))
    }

    /** A refine that failed left one slot in the strip and took the others away. */
    @Test fun aFailedRefineLeavesTheOptionsInTheStrip() {
        val r1 = Round("r1", "p1", "live", 1, listOf(opt("a0", "r1", 0, "ready", "a0.png"), opt("a1", "r1", 1, "ready", "a1.png")))
        val r2 = Round("r2", "p1", "refine", 2, listOf(opt("b0", "r2", 0, "failed")))
        assertEquals(listOf("a0", "a1"), StripSlots.compute(state(r1, r2)).map { it.option.id })
        assertTrue(StripSlots.roundFailed(state(r1, r2)))
        assertTrue(StripSlots.refineFailed(state(r1, r2)))
        assertFalse(StripSlots.refineFailed(state(r1)))
    }

    @Test fun pendingWithNoHistoryIsPlaceholder() {
        val r = Round("r1", "p1", "live", 1, listOf(opt("a0", "r1", 0, "pending")))
        val s = StripSlots.compute(state(r))[0]
        assertNull(s.image)
        assertTrue(s.updating)
    }

    @Test fun noRoundsOnPageNoSlots() {
        val r = Round("r2", "p2", "live", 2, listOf(opt("b0", "r2", 0, "ready", "b0.png")))
        assertTrue(StripSlots.compute(state(r)).isEmpty())
    }
}

class ClaudeLabelTest {
    @Test fun noStatusNoLabel() = assertEquals(ClaudeLabel.Kind.NONE, ClaudeLabel.of(null, 0).kind)

    @Test fun sentThenNotListeningAfter20s() {
        val st = ClaudeStatus("sent", null, 1000)
        assertEquals(ClaudeLabel.Kind.SENT, ClaudeLabel.of(st, 20_999).kind)
        assertEquals(ClaudeLabel.Kind.NOT_LISTENING, ClaudeLabel.of(st, 21_000).kind)
    }

    /** Round 4 X: "No AI answer" from half an hour ago still filled the lane. The AI's own words stay. */
    @Test fun aStatusWithNoWordsGoesAfterFiveMinutes() {
        val late = 1000 + ClaudeLabel.STALE_MS
        assertEquals(ClaudeLabel.Kind.NOT_LISTENING, ClaudeLabel.of(ClaudeStatus("sent", null, 1000), late - 1).kind)
        assertEquals(ClaudeLabel.Kind.NONE, ClaudeLabel.of(ClaudeStatus("sent", null, 1000), late).kind)
        assertEquals(ClaudeLabel.Kind.NONE, ClaudeLabel.of(ClaudeStatus("done", null, 1000), late).kind)
        assertEquals(ClaudeLabel.Kind.RECEIVED, ClaudeLabel.of(ClaudeStatus("received", null, 1000), late).kind)
        assertEquals(ClaudeLabel.Kind.REPLY, ClaudeLabel.of(ClaudeStatus("done", "on it", 1000), late).kind)
    }

    @Test fun receivedAndDoneCarryText() {
        assertEquals(ClaudeLabel(ClaudeLabel.Kind.RECEIVED, null), ClaudeLabel.of(ClaudeStatus("received", null, 1), 99_999))
        assertEquals(ClaudeLabel(ClaudeLabel.Kind.REPLY, "on it"), ClaudeLabel.of(ClaudeStatus("received", "on it", 1), 5))
        assertEquals(ClaudeLabel(ClaudeLabel.Kind.REPLY, "done"), ClaudeLabel.of(ClaudeStatus("done", "done", 1), 5))
        assertEquals(ClaudeLabel.Kind.DONE, ClaudeLabel.of(ClaudeStatus("done", null, 1), 5).kind)
    }
}

class PauseRuleTest {
    private fun budget(session: Double, day: Double, paused: Boolean = true) =
        Budget(sessionAud = session, capSessionAud = 3.0, dayAud = day, capDayAud = 8.0, paused = paused)

    /** "Add A$2" raises the session's cap only. At the day's cap it changed nothing on the screen. */
    @Test fun addingToTheSessionHelpsOnlyAtTheSessionCap() {
        assertEquals(PauseRule.SESSION, PauseRule.of(budget(3.0, 5.0)))
        assertEquals(PauseRule.DAY, PauseRule.of(budget(1.0, 8.0)))
        assertEquals(PauseRule.DAY, PauseRule.of(budget(3.0, 8.0)))
    }

    @Test fun notPaused() {
        assertEquals(PauseRule.NONE, PauseRule.of(budget(1.0, 2.0, paused = false)))
        assertEquals(PauseRule.NONE, PauseRule.of(null))
    }
}

class RefSwitchTest {
    @Test fun switchesOnlyWhenPenIdleThreeSeconds() {
        assertTrue(RefSwitch.canSwitch(penDown = false, lastStrokeEndMs = 1000, nowMs = 4000))
        assertFalse(RefSwitch.canSwitch(penDown = false, lastStrokeEndMs = 1001, nowMs = 4000))
        assertFalse(RefSwitch.canSwitch(penDown = true, lastStrokeEndMs = 0, nowMs = 100_000))
        assertTrue(RefSwitch.canSwitch(penDown = false, lastStrokeEndMs = null, nowMs = 0))
    }
}
