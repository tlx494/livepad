package com.danielodea.livepad.data

import com.danielodea.livepad.core.LocalSession
import com.danielodea.livepad.core.LocalSnapshot
import com.danielodea.livepad.core.LocalStore
import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.PageAdd
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.Protocol
import com.danielodea.livepad.protocol.Segment
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.StrokeErase
import com.danielodea.livepad.protocol.Undo
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import kotlin.random.Random

/** The drawing already on the phone must survive the new app, also when the phone dies half way. */
class CarryOverTest {
    @get:Rule val tmp = TemporaryFolder()
    private val title: (Long) -> String = { "15 Dec, 9:41 am" }

    private fun stroke(id: String, page: String, points: Int = 2, seed: Int = 1): Stroke {
        val r = Random(seed)
        return Stroke(id, page, "pen", "#1A1A1A", 3.0, List(points) { Point(r.nextDouble() * 1000, r.nextDouble() * 1300, r.nextDouble(), 1_700_000_000_000 + seed * 1000L + it * 4) })
    }

    /** As large as a drawing gets: 4 pages, 1600 lines of 110 points, pictures, words. */
    private fun real(): LocalSnapshot {
        val pages = listOf(Page("pg_1", 0.75), Page("pg_2", 0.75, "Logo"), Page("pg_3", 1.5, refImage = "local/pic_a.jpg"), Page("pg_4", 0.75, refImage = "local/pic_b.jpg"))
        val st = SessionState(
            id = "ses_0123456789ab", pages = pages, currentPageId = "pg_2",
            strokes = List(1600) { stroke("st_$it", pages[it % 4].id, 110, it) },
            segments = List(40) { Segment("segp_$it", "a line of words $it", final = true, src = "mic", t0 = it * 1000L, t1 = it * 1000L + 900) },
        )
        return LocalSnapshot(st, localOnly = true)
    }

    private fun old(dir: File, s: LocalSnapshot) {
        LocalStore(File(dir, "local/session.json")).save(s)
        File(dir, "local/pic_a.jpg").writeBytes(ByteArray(300_000) { (it % 251).toByte() })
        File(dir, "local/pic_b.jpg").writeBytes(ByteArray(200_000) { (it % 13).toByte() })
    }

    private fun assertCarried(dir: File, s: LocalSnapshot) {
        val store = DesignStore(File(dir, "designs"))
        val d = store.get(s.state.id)!!
        assertEquals(s.state.copy(title = d.state.title), d.state)
        assertEquals("15 Dec, 9:41 am", d.state.title)
        for (p in listOf("local/pic_a.jpg", "local/pic_b.jpg")) assertArrayEquals(File(dir, p).readBytes(), store.file(d.id, p)!!.readBytes())
        assertFalse(File(dir, "local/session.json").exists())
        assertTrue(File(dir, "local/session.carried.json").exists())
    }

    @Test fun aRealSizedDrawingLosesNothing() {
        val dir = tmp.newFolder()
        val s = real()
        old(dir, s)
        assertTrue("real sized", File(dir, "local/session.json").length() > 8_000_000)
        assertEquals(CarryOver.Result.Carried(s.state.id), CarryOver(dir, DesignStore(File(dir, "designs"))).run(title))
        assertCarried(dir, s)
        assertEquals(CarryOver.Result.Nothing, CarryOver(dir, DesignStore(File(dir, "designs"))).run(title))
    }

    @Test fun killedAnywhereTheNextStartFinishesIt() {
        val s = real().let { it.copy(state = it.state.copy(strokes = it.state.strokes.take(40))) }
        var steps = 0
        tmp.newFolder().let { dir ->
            old(dir, s)
            val count: (String) -> Unit = { steps++ }
            CarryOver(dir, DesignStore(File(dir, "designs"), count), count).run(title)
        }
        assertTrue("$steps", steps >= 10)
        for (at in 0 until steps) {
            val dir = tmp.newFolder()
            old(dir, s)
            var n = 0
            val kill: (String) -> Unit = { if (n++ == at) throw Killed() }
            runCatching { CarryOver(dir, DesignStore(File(dir, "designs"), kill), kill).run(title) }
            // nothing is ever only half there: the old file, or the design, or both
            CarryOver(dir, DesignStore(File(dir, "designs"))).run(title)
            assertCarried(dir, s)
        }
    }

    @Test fun whatWasDrawnAfterTheCarryOverIsNotWrittenOver() {
        val dir = tmp.newFolder()
        val s = real().let { it.copy(state = it.state.copy(strokes = it.state.strokes.take(4))) }
        old(dir, s)
        val store = DesignStore(File(dir, "designs"))
        runCatching { CarryOver(dir, store) { if (it == "saved") throw Killed() }.run(title) }
        val d = store.get(s.state.id)!!
        store.save(d.copy(state = d.state.copy(strokes = d.state.strokes + stroke("st_new", "pg_1"))))
        CarryOver(dir, store).run(title)
        assertEquals(5, store.get(s.state.id)!!.state.strokes.size)
        assertTrue(File(dir, "local/session.carried.json").exists())
    }

    @Test fun theOldAppKilledBetweenItsTwoFiles() {
        val dir = tmp.newFolder()
        val s = real().let { it.copy(state = it.state.copy(strokes = it.state.strokes.take(4))) }
        old(dir, s)
        File(dir, "local/session.json").renameTo(File(dir, "local/session.json.tmp"))
        CarryOver(dir, DesignStore(File(dir, "designs"))).run(title)
        assertCarried(dir, s)
    }

    @Test fun anOldFileThatCannotBeReadIsLeftWhereItIs() {
        val dir = tmp.newFolder()
        File(dir, "local").mkdirs()
        File(dir, "local/session.json").writeText("{\"state\":{\"id\":")
        assertEquals(CarryOver.Result.Unreadable, CarryOver(dir, DesignStore(File(dir, "designs"))).run(title))
        assertTrue(File(dir, "local/session.json").exists())
    }

    @Test fun aDrawingFromAComputerKeepsItsHomeAndWhatItHasNotSent() {
        val dir = tmp.newFolder()
        val a = stroke("st_a", "pg_1"); val b = stroke("st_b", "pg_1", seed = 2); val gone = stroke("st_gone", "pg_1", seed = 3)
        val st = SessionState(id = "ses_0123456789ab", title = "Hat", rev = 44, pages = listOf(Page("pg_1", 0.75), Page("pg_2", 0.75)), currentPageId = "pg_1", strokes = listOf(a, b))
        // b drawn, gone drawn and undone, a erased and the erase undone, a page added
        val queue: List<ClientMessage> = listOf(StrokeAdd(b), StrokeAdd(gone), Undo("cl"), StrokeErase(listOf("st_a")), Undo("cl"), PageAdd(Page("pg_2", 0.75)))
        LocalStore(File(dir, "local/session.json")).save(LocalSnapshot(st, localOnly = false, host = "abcd", outbox = LocalSnapshot.encodeOutbox(queue)))
        CarryOver(dir, DesignStore(File(dir, "designs"))).run(title)
        val d = DesignStore(File(dir, "designs")).get(st.id)!!
        assertEquals("abcd", d.home?.key)
        assertTrue(d.there)
        assertEquals(44, d.baseRev)
        assertEquals("Hat", d.state.title)
        assertEquals(listOf(StrokeAdd(b), PageAdd(Page("pg_2", 0.75)), StrokeErase(listOf("st_gone"))), d.pending.map { it.message() })
        assertEquals(b.points.last().t, d.pending[0].t)
        assertEquals(d.pending.size, d.pending.map { it.id }.toSet().size)
    }

    @Test fun aPictureOnItsWayToTheComputerStillIs() {
        val st = LocalSession.fresh(0.75, "ses_0123456789ab", "pg_1")
        val d = CarryOver.design(LocalSnapshot(st, localOnly = false, host = "k", pictures = mapOf("pg_1" to "local/pic_a.jpg")), 1000, title)
        assertEquals("local/pic_a.jpg", d.state.pages.single().refImage)
        assertTrue(Protocol.json.encodeToString(com.danielodea.livepad.core.Design.serializer(), d).contains("pic_a"))
    }
}
