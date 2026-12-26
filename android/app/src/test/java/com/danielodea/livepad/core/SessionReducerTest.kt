package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Budget
import com.danielodea.livepad.protocol.BudgetMsg
import com.danielodea.livepad.protocol.LiveSet
import com.danielodea.livepad.protocol.OpMsg
import com.danielodea.livepad.protocol.Option
import com.danielodea.livepad.protocol.OptionFailed
import com.danielodea.livepad.protocol.OptionPick
import com.danielodea.livepad.protocol.OptionReady
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.PageAdd
import com.danielodea.livepad.protocol.PageSelect
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.RefPushed
import com.danielodea.livepad.protocol.Round
import com.danielodea.livepad.protocol.RoundStarted
import com.danielodea.livepad.protocol.Segment
import com.danielodea.livepad.protocol.Selection
import com.danielodea.livepad.protocol.SelectionAdd
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.StrokeErase
import com.danielodea.livepad.protocol.TranscriptEdit
import com.danielodea.livepad.protocol.TranscriptFinal
import com.danielodea.livepad.protocol.TranscriptPartial
import com.danielodea.livepad.protocol.XY
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionReducerTest {
    private val base = SessionState(id = "s", pages = listOf(Page("p1", 0.7)), currentPageId = "p1")
    private fun s(id: String) = Stroke(id, "p1", "pen", "#000000", 3.0, listOf(Point(0.0, 0.0, 1.0, 0)))

    @Test fun strokeAddIsIdempotent() {
        var st = SessionReducer.applyOp(base, StrokeAdd(s("a")))
        st = SessionReducer.applyOp(st, StrokeAdd(s("a")))
        assertEquals(1, st.strokes.size)
    }

    @Test fun eraseRemovesAndIsIdempotent() {
        var st = SessionReducer.applyOp(base, StrokeAdd(s("a")))
        st = SessionReducer.applyOp(st, StrokeErase(listOf("a", "zzz")))
        st = SessionReducer.applyOp(st, StrokeErase(listOf("a")))
        assertTrue(st.strokes.isEmpty())
    }

    @Test fun pageAddAndSelect() {
        var st = SessionReducer.applyOp(base, PageAdd(Page("p2", 1.0)))
        st = SessionReducer.applyOp(st, PageAdd(Page("p2", 1.0)))
        assertEquals(2, st.pages.size)
        st = SessionReducer.applyOp(st, PageSelect("p2"))
        assertEquals("p2", st.currentPageId)
    }

    @Test fun selectionAddIdempotent() {
        val sel = Selection("x", "p1", listOf(XY(0.0, 0.0), XY(1.0, 0.0), XY(0.0, 1.0)), 0, 1)
        val st = SessionReducer.applyOp(SessionReducer.applyOp(base, SelectionAdd(sel)), SelectionAdd(sel))
        assertEquals(1, st.selections.size)
    }

    @Test fun optionPickSetsUnderlayOnCurrentPageAndNullClears() {
        var st = SessionReducer.applyOp(base, OptionPick("o1", 0.5))
        assertEquals("o1", st.pages[0].underlay!!.optionId)
        assertEquals(0.5, st.pages[0].underlay!!.opacity, 0.0)
        st = SessionReducer.applyOp(st, OptionPick(null))
        assertNull(st.pages[0].underlay)
    }

    @Test fun transcriptEditMarksEdited() {
        val seg = Segment("g1", "helo", emptyList(), final = true, t0 = 0, t1 = 1)
        var st = SessionReducer.apply(base, TranscriptFinal(seg))
        st = SessionReducer.applyOp(st, TranscriptEdit("g1", "hello"))
        assertEquals("hello", st.segments[0].text)
        assertEquals(true, st.segments[0].edited)
    }

    @Test fun partialReplacesPreviousPartialAndFinalReplacesPartial() {
        var st = SessionReducer.apply(base, TranscriptPartial(Segment("a", "hi", final = false, t0 = 0, t1 = 1)))
        st = SessionReducer.apply(st, TranscriptPartial(Segment("b", "hi there", final = false, t0 = 0, t1 = 2)))
        assertEquals(listOf("hi there"), st.segments.map { it.text })
        st = SessionReducer.apply(st, TranscriptFinal(Segment("c", "hi there.", final = true, t0 = 0, t1 = 2)))
        assertEquals(listOf("hi there."), st.segments.map { it.text })
        st = SessionReducer.apply(st, TranscriptPartial(Segment("d", "next", final = false, t0 = 3, t1 = 4)))
        assertEquals(listOf("hi there.", "next"), st.segments.map { it.text })
    }

    @Test fun roundsAndOptions() {
        val round = Round("r1", "p1", "live", 5, listOf(Option("o1", "r1", 0, "pending"), Option("o2", "r1", 1, "pending")))
        var st = SessionReducer.apply(base, RoundStarted(round))
        st = SessionReducer.apply(st, OptionReady("r1", Option("o1", "r1", 0, "ready", image = "gens/r1/o1.png")))
        st = SessionReducer.apply(st, OptionFailed("r1", "o2", "boom"))
        val opts = st.rounds.last().options
        assertEquals("ready", opts[0].status)
        assertEquals("gens/r1/o1.png", opts[0].image)
        assertEquals("failed", opts[1].status)
    }

    @Test fun optionReadyForUnknownOptionAppends() {
        val round = Round("r1", "p1", "live", 5, emptyList())
        var st = SessionReducer.apply(base, RoundStarted(round))
        st = SessionReducer.apply(st, OptionReady("r1", Option("c1", "r1", 0, "ready", image = "x.png", source = "claude")))
        assertEquals(1, st.rounds.last().options.size)
    }

    @Test fun refPushedAddsPageButDoesNotSwitch() {
        // The app switches only when the pen has been idle 3 s (RefSwitch); otherwise it shows a chip.
        val st = SessionReducer.apply(base, RefPushed(Page("p9", 1.5, refImage = "refs/a.png")))
        assertEquals("p1", st.currentPageId)
        assertEquals(2, st.pages.size)
    }

    @Test fun gpuAndClaude() {
        var st = SessionReducer.apply(base, com.danielodea.livepad.protocol.GpuMsg("warming"))
        assertEquals("warming", st.gpu)
        st = SessionReducer.apply(st, com.danielodea.livepad.protocol.ClaudeMsg("sent", null, 9))
        assertEquals(com.danielodea.livepad.protocol.ClaudeStatus("sent", null, 9), st.claude)
    }

    @Test fun opMessageAppliesOpAndRev() {
        val st = SessionReducer.apply(base, OpMsg(LiveSet(true), rev = 12, by = "c2"))
        assertTrue(st.live)
        assertEquals(12L, st.rev)
    }

    @Test fun budget() {
        val st = SessionReducer.apply(base, BudgetMsg(Budget(1.0, 2.0, 3.0, 4.0, true)))
        assertTrue(st.budget.paused)
    }

    @Test fun newestOptionsForPage() {
        val r1 = Round("r1", "p1", "live", 1, listOf(Option("a", "r1", 0, "ready")))
        val r2 = Round("r2", "p2", "live", 2, listOf(Option("b", "r2", 0, "ready")))
        val st = base.copy(rounds = listOf(r1, r2))
        assertEquals(listOf("a"), SessionReducer.newestOptions(st).map { it.id })
        assertEquals("r1", SessionReducer.newestRound(st)!!.id)
        assertEquals("a", SessionReducer.findOption(st, "a")!!.id)
    }

    @Test fun newestSelectionOnPage() {
        val a = Selection("a", "p1", emptyList(), 0, 1)
        val b = Selection("b", "p1", emptyList(), 2, 3)
        val c = Selection("c", "p2", emptyList(), 4, 5)
        assertEquals("b", SessionReducer.newestSelection(base.copy(selections = listOf(a, b, c)), "p1")!!.id)
    }

    // ---- v1.1 ops ----
    private fun pages3(): SessionState {
        var st = SessionReducer.applyOp(base, PageAdd(Page("p2", 1.0)))
        st = SessionReducer.applyOp(st, PageAdd(Page("p3", 1.0)))
        st = SessionReducer.applyOp(st, StrokeAdd(Stroke("a", "p1", "pen", "#000000", 2.0, emptyList())))
        return SessionReducer.applyOp(st, StrokeAdd(Stroke("b", "p2", "pen", "#000000", 2.0, emptyList())))
    }

    @Test fun pageRenameSetsAndClears() {
        var st = SessionReducer.applyOp(pages3(), com.danielodea.livepad.protocol.PageRename("p2", "Front"))
        assertEquals("Front", st.pages[1].title)
        st = SessionReducer.applyOp(st, com.danielodea.livepad.protocol.PageRename("p2", ""))
        assertNull(st.pages[1].title)
    }

    @Test fun pageDeleteDropsStrokesMovesCurrentNeverLast() {
        var st = SessionReducer.applyOp(pages3(), com.danielodea.livepad.protocol.PageDelete("p2"))
        assertEquals(listOf("p1", "p3"), st.pages.map { it.id })
        assertEquals(listOf("a"), st.strokes.map { it.id })
        st = SessionReducer.applyOp(st, PageSelect("p3"))
        st = SessionReducer.applyOp(st, com.danielodea.livepad.protocol.PageDelete("p3"))
        assertEquals("p1", st.currentPageId)
        st = SessionReducer.applyOp(st, com.danielodea.livepad.protocol.PageDelete("p1"))
        assertEquals(1, st.pages.size)
    }

    @Test fun sessionUpdateAndSelectionRemove() {
        var st = SessionReducer.applyOp(base, com.danielodea.livepad.protocol.SessionUpdate("Arm", "website"))
        assertEquals("Arm" to "website", st.title to st.project)
        st = SessionReducer.applyOp(st, com.danielodea.livepad.protocol.SessionUpdate(" ", ""))
        assertEquals("Arm", st.title)
        assertNull(st.project)
        val sel = Selection("x", "p1", emptyList(), 0, 1)
        st = SessionReducer.applyOp(SessionReducer.applyOp(st, SelectionAdd(sel)), com.danielodea.livepad.protocol.SelectionRemove("x"))
        assertTrue(st.selections.isEmpty())
    }

    @Test fun emptyTranscriptEditEmptiesSegment() {
        val seg = Segment("g1", "helo", listOf(com.danielodea.livepad.protocol.Word("helo", 0, 1)), final = true, t0 = 0, t1 = 1)
        val st = SessionReducer.applyOp(SessionReducer.apply(base, TranscriptFinal(seg)), TranscriptEdit("g1", ""))
        assertEquals("", st.segments[0].text)
        assertTrue(st.segments[0].words.isEmpty())
        assertEquals(true, st.segments[0].edited)
    }

    @Test fun optionPickFillsImageAndOpacityOnlyKeepsIt() {
        val r = Round("r1", "p1", "live", 1, listOf(Option("o1", "r1", 0, "ready", image = "gens/r1/o1.png")))
        var st = SessionReducer.apply(base, RoundStarted(r))
        st = SessionReducer.applyOp(st, OptionPick("o1"))
        assertEquals("gens/r1/o1.png", st.pages[0].underlay!!.image)
        st = SessionReducer.applyOp(st, OptionPick("o1", 0.8))
        assertEquals(0.8, st.pages[0].underlay!!.opacity, 0.0)
        assertEquals("gens/r1/o1.png", st.pages[0].underlay!!.image)
        st = SessionReducer.applyOp(st, OptionPick("old", null, "gens/r0/old.png"))
        assertEquals("gens/r0/old.png", st.pages[0].underlay!!.image)
    }

    @Test fun gpuEtaAndSettings() {
        var st = SessionReducer.apply(base, com.danielodea.livepad.protocol.GpuMsg("warming", 30000))
        assertEquals(30000L, st.gpuEtaMs)
        st = SessionReducer.apply(st, com.danielodea.livepad.protocol.GpuMsg("ready"))
        assertNull(st.gpuEtaMs)
        st = SessionReducer.apply(st, com.danielodea.livepad.protocol.SettingsMsg(com.danielodea.livepad.protocol.ServerSettings(options = 2)))
        assertEquals(2, st.settings!!.options)
    }
}

class SessionReducerHiddenSegmentsTest {
    private fun seg(id: String, text: String, edited: Boolean? = null) =
        com.danielodea.livepad.protocol.Segment(id, text, final = true, edited = edited, t0 = 0, t1 = 0)
    private val base = com.danielodea.livepad.protocol.SessionState(id = "s", segments = listOf(seg("a", "hello"), seg("b", "world")))

    @org.junit.Test fun emptiedLineIsHidden() {
        val st = SessionReducer.withoutRemovedSegments(SessionReducer.applyOp(base, com.danielodea.livepad.protocol.TranscriptEdit("a", " ")))
        org.junit.Assert.assertEquals(listOf("b"), st.segments.map { it.id })
    }

    @org.junit.Test fun hiddenLinesStayHiddenInState() {
        val st = base.copy(segments = base.segments + seg("c", "", edited = true))
        val out = SessionReducer.withoutRemovedSegments(SessionReducer.apply(base, com.danielodea.livepad.protocol.StateMsg(st)))
        org.junit.Assert.assertEquals(listOf("a", "b"), out.segments.map { it.id })
    }

    @org.junit.Test fun editedLineKeepsText() {
        val st = SessionReducer.applyOp(base, com.danielodea.livepad.protocol.TranscriptEdit("a", "hi"))
        org.junit.Assert.assertEquals("hi", st.segments.first().text)
    }
}
