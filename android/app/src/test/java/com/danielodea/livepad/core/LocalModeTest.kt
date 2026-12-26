package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.TranscriptAdd
import com.danielodea.livepad.protocol.Hello
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.PageAdd
import com.danielodea.livepad.protocol.PageDelete
import com.danielodea.livepad.protocol.PageRename
import com.danielodea.livepad.protocol.PageSelect
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.Protocol
import com.danielodea.livepad.protocol.RefPushed
import com.danielodea.livepad.protocol.Round
import com.danielodea.livepad.protocol.SessionImport
import com.danielodea.livepad.protocol.Segment
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.StateMsg
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.StrokeErase
import com.danielodea.livepad.protocol.Underlay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** Round 2 (P): drawing with no computer paired, kept across restarts, carried over on pairing. */
class LocalModeTest {
    @get:Rule val tmp = TemporaryFolder()

    private fun stroke(id: String, page: String, x: Double = 10.0) =
        Stroke(id, page, "pen", "#1A1A1A", 3.0, listOf(Point(x, 20.0, 0.5, 1000), Point(x + 50, 80.0, 0.6, 1016)))

    /** Two pages with ink, drawn the way the controller does it: the same reducer as for a server session. */
    private fun twoPages(): SessionState {
        var st = LocalSession.fresh(0.75, id = "ses_aaaaaaaaaaaa", pageId = "pg_1")
        st = SessionReducer.applyOp(st, StrokeAdd(stroke("st_1", "pg_1")))
        st = SessionReducer.applyOp(st, StrokeAdd(stroke("st_2", "pg_1", 200.0)))
        st = SessionReducer.applyOp(st, PageAdd(Page("pg_2", 0.75)))
        st = SessionReducer.applyOp(st, PageSelect("pg_2"))
        st = SessionReducer.applyOp(st, StrokeAdd(stroke("st_3", "pg_2")))
        return st
    }

    @Test fun freshSessionHasOnePageAnImportableIdAndLiveOff() {
        val st = LocalSession.fresh()
        assertEquals(1, st.pages.size)
        assertEquals(st.pages[0].id, st.currentPageId)
        assertTrue(Regex("^ses_[a-z0-9]{6,32}$").matches(st.id))
        assertFalse(st.live)
        assertFalse(Designs.hasInk(st))
    }

    @Test fun reducerWorksOnLocalPages() {
        var st = twoPages()
        assertEquals(listOf("pg_1", "pg_2"), st.pages.map { it.id })
        assertEquals("pg_2", st.currentPageId)
        assertEquals(3, st.strokes.size)
        // erase, the undo of an erase (re-add), rename, delete: all local, all the shared reducer
        st = SessionReducer.applyOp(st, StrokeErase(listOf("st_2")))
        assertEquals(listOf("st_1", "st_3"), st.strokes.map { it.id })
        st = SessionReducer.applyOp(st, StrokeAdd(stroke("st_2", "pg_1", 200.0)))
        assertEquals(3, st.strokes.size)
        st = SessionReducer.applyOp(st, PageRename("pg_2", "Side"))
        assertEquals("Side", st.pages[1].title)
        st = SessionReducer.applyOp(st, PageDelete("pg_2"))
        assertEquals(listOf("pg_1"), st.pages.map { it.id })
        assertEquals("pg_1", st.currentPageId)
        assertEquals(listOf("st_1", "st_2"), st.strokes.map { it.id })
        assertTrue(Designs.hasInk(st))
    }

    @Test fun localStoreRoundTripsTheSessionAndTheOutbox() {
        val file = File(tmp.root, "local/session.json")
        val store = LocalStore(file)
        assertNull(store.load())
        val st = twoPages().copy(title = "Shelf")
        val outbox = listOf(StrokeAdd(stroke("st_9", "pg_2")), StrokeErase(listOf("st_1")), PageSelect("pg_1"))
        store.save(LocalSnapshot(st, localOnly = false, host = "10.0.2.2:7786", importPending = true,
            outbox = LocalSnapshot.encodeOutbox(outbox), pictures = mapOf("pg_2" to "local/pic_1.jpg")))
        assertFalse(File(file.path + ".tmp").exists())

        val back = LocalStore(file).load()!!
        assertEquals(st, back.state)
        assertFalse(back.localOnly)
        assertEquals("10.0.2.2:7786", back.host)
        assertTrue(back.importPending)
        assertEquals(outbox, back.outboxMessages())
        assertEquals(mapOf("pg_2" to "local/pic_1.jpg"), back.pictures)
    }

    @Test fun aDamagedFileLoadsAsNothing() {
        val file = File(tmp.root, "session.json")
        file.writeText("{\"state\": {\"id\": ")
        assertNull(LocalStore(file).load())
    }

    @Test fun outboxSurvivesARestartAndResendsEverything() {
        val ob = Outbox()
        val first = ob.enqueue(StrokeAdd(stroke("st_1", "pg_1")))
        ob.enqueue(StrokeAdd(stroke("st_2", "pg_1")))
        ob.markSent(listOf(first)) // on the wire, not echoed
        val again = Outbox()
        again.restore(ob.pending())
        assertEquals(listOf("st_1", "st_2"), again.toSend().map { (it as StrokeAdd).stroke.id })
        assertEquals("the same ids, so the computer takes each once", ob.pending().map { it.id }, again.pending().map { it.id })
    }

    private fun line(id: String, t: Long, final: Boolean = true) = Segment(id, "words $id", final = final, t0 = t, t1 = t + 500)

    @Test fun wordsAloneAreWorthCarrying() {
        val st = LocalSession.fresh().copy(segments = listOf(line("segp_1", 100), line("segp_2", 200, final = false)))
        assertTrue(Designs.hasInk(st))
    }

    @Test fun importCarriesPagesAndStrokesWithoutPictures() {
        val st = SessionReducer.apply(twoPages(), RefPushed(Page("pg_3", 1.5, refImage = "local/pic_3.jpg")))
        val imp = LocalSession.toImport(st)
        assertEquals(st.id, imp.id)
        assertNull(imp.title)
        assertEquals(listOf("pg_1", "pg_2", "pg_3"), imp.pages.map { it.id })
        assertTrue(imp.pages.all { it.refImage == null && it.underlay == null })
        assertEquals(1.5, imp.pages[2].aspect, 0.0)
        assertEquals(st.strokes, imp.strokes)
        assertEquals("pg_2", imp.currentPageId)
    }

    @Test fun importCarriesFinishedLines() {
        val line = Segment("segp_1", "a shelf", final = true, src = "stt", t0 = 5, t1 = 9)
        val base = LocalSession.fresh()
        assertNull(LocalSession.toImport(base).segments)
        val st = base.copy(segments = listOf(line, line.copy(id = "segp_2", text = "", edited = true), line.copy(id = "segp_3", final = false)))
        assertEquals(listOf(line), LocalSession.toImport(st).segments)
    }

    @Test fun aLineMadeWhileTheComputerIsAwayReplacesItsPartialAndGoesOutUntilTheComputerHasIt() {
        val line = Segment("segp_1", "a shelf", final = true, src = "stt", t0 = 5, t1 = 9)
        val showing = LocalSession.fresh().copy(segments = listOf(line.copy(text = "a", final = false)))
        val st = SessionReducer.applyOp(showing, TranscriptAdd(line))
        assertEquals(listOf(line), st.segments)
        val edited = st.copy(segments = listOf(line.copy(text = "a shell", edited = true)))
        assertEquals("a resend never undoes an edit", edited, SessionReducer.applyOp(edited, TranscriptAdd(line)))

        val box = Outbox()
        box.markSent(listOf(box.enqueue(TranscriptAdd(line))))
        assertEquals(1, box.size())
        box.reconcile(LocalSession.fresh()); assertEquals(1, box.size())
        box.reconcile(st); assertEquals(0, box.size())
        box.enqueue(TranscriptAdd(line)); box.onEcho(TranscriptAdd(line.copy(text = "cleaned")))
        assertEquals(0, box.size())
    }

    @Test fun importStateIsAppliedLikeAnyState() {
        val st = twoPages()
        val fromServer = st.copy(rev = 5, live = true)
        assertEquals(fromServer, SessionReducer.apply(st, StateMsg(fromServer)))
    }
}
