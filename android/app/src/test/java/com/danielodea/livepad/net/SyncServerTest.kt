package com.danielodea.livepad.net

import com.danielodea.livepad.core.Design
import com.danielodea.livepad.core.DesignChange
import com.danielodea.livepad.core.Designs
import com.danielodea.livepad.core.Home
import com.danielodea.livepad.core.LocalSession
import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.core.SyncRules
import com.danielodea.livepad.data.DesignLibrary
import com.danielodea.livepad.data.DesignStore
import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.ImageAdd
import com.danielodea.livepad.protocol.ImageUpdate
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.PageAdd
import com.danielodea.livepad.protocol.PageDelete
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.Segment
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.SessionUpdate
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.StrokeErase
import com.danielodea.livepad.protocol.SyncOp
import com.danielodea.livepad.protocol.SyncPush
import com.danielodea.livepad.protocol.TranscriptAdd
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.util.Base64

/**
 * The phone's sync against a running server, every row of the table in docs/reports/round5-b.md, and with the
 * phone killed at each step. Skipped unless a test server is named:
 * `LIVEPAD_SYNC_SERVER=127.0.0.1:7794 LIVEPAD_SYNC_TOKEN=<file with the token> ./gradlew :app:testDebugUnitTest --tests '*SyncServerTest'`
 */
class SyncServerTest {
    @get:Rule val tmp = TemporaryFolder()
    private val server = System.getenv("LIVEPAD_SYNC_SERVER").orEmpty()
    private lateinit var pairing: Pairing
    private lateinit var pc: SyncApi
    private lateinit var home: Home

    @Before fun setUp() {
        assumeTrue("no test server named", server.isNotEmpty())
        assertFalse("7777 is the server in daily use", server.endsWith(":7777"))
        pairing = Pairing(server, File(System.getenv("LIVEPAD_SYNC_TOKEN")!!).readText().trim())
        pc = SyncApi(OkHttpClient(), pairing)
        home = pc.list().let { Home(it.computerId, "key", it.computerName) }
    }

    private class Killed : IOException("killed")

    /** A phone: its folder, and an app that can be killed after [lives] steps (a file written, a call made or answered). */
    private inner class Phone(val dir: File, val client: String = "phone_" + dir.name) {
        var lives = Int.MAX_VALUE
        private fun step() { if (lives-- <= 0) throw Killed() }
        private val http = OkHttpClient.Builder().addInterceptor { chain ->
            step()
            // the second one: the computer has done it, and the phone never hears
            chain.proceed(chain.request()).also { r -> try { step() } catch (e: Killed) { r.close(); throw e } }
        }.build()
        var library = open()

        private fun open() = DesignLibrary(DesignStore(dir) { step() }) { "t$it" }.also { it.load() }
        fun restart() { lives = Int.MAX_VALUE; library = open() }

        fun sync() { engine().all(SyncApi(http, pairing).list()) }
        fun engine() = SyncEngine(SyncApi(http, pairing), library, client, home)
        fun state(id: String): SessionState = library.design(id)!!.state
        fun draw(id: String, msg: ClientMessage) = library.change(id, msg)
        fun make(): String {
            val t = System.currentTimeMillis()
            val d = Design(LocalSession.fresh(0.75).copy(title = "Hat"), t, t)
            library.add(SyncRules.settleAt(d, home))
            return d.id
        }
    }

    private fun phone(name: String = "a") = Phone(tmp.newFolder(name))
    private var n = 0
    private fun id(p: String) = Designs.newId(p)
    private fun ink(page: String, id: String = id("st")) = StrokeAdd(Stroke(id, page, "pen", "#1C1C1E", 5.0, (0..5).map { Point(it * 10.0, 20.0, 0.5, it * 16L) }))
    private fun at(id: String) = pc.get(id)!!.state
    /** A change made at the computer, [later] ms from now. */
    private fun there(id: String, vararg msg: ClientMessage, later: Long = 0) {
        val r = pc.push(id, SyncPush("pc", home.computerId!!, at(id).rev, null, msg.map { SyncOp(id("op"), System.currentTimeMillis() + later, it) }))
        assertTrue("$r", r is SyncApi.Push.Ok)
    }
    private fun ids(s: SessionState) = s.strokes.mapTo(HashSet()) { it.id }
    private fun same(p: Phone, id: String) {
        val a = p.state(id); val b = at(id)
        assertEquals(ids(b), ids(a)); assertEquals(b.title, a.title); assertEquals(b.pages.map { it.id }, a.pages.map { it.id })
        assertEquals(b.images.orEmpty().map { it.id to it.x }.toSet(), a.images.orEmpty().map { it.id to it.x }.toSet())
        assertEquals(0, p.library.design(id)!!.pending.size)
    }
    private val png: ByteArray = Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
    private fun picture(p: Phone, design: String, page: String): PlacedImage {
        val path = LocalSession.PICTURE_PREFIX + id("pic") + ".png"
        p.library.putPicture(design, path, png)
        return PlacedImage(id("im"), page, path, 500.0, 500.0, 100.0, 100.0, 0.0, 0, System.currentTimeMillis())
    }

    @Test fun addedOnBothSidesIsJoined() {
        val p = phone(); val id = p.make(); val page = p.state(id).currentPageId
        p.draw(id, ink(page)); p.sync(); same(p, id)
        val mine = ink(page); val theirs = ink(page); val second = Page(id("pg"), 0.75)
        val im = picture(p, id, page)
        p.draw(id, mine); p.draw(id, PageAdd(second)); p.draw(id, ink(second.id)); p.draw(id, ImageAdd(im)); p.draw(id, ink(page))
        p.draw(id, TranscriptAdd(Segment("segp_" + id("x").drop(2), "a hat", final = true, t0 = 1, t1 = 2)))
        there(id, theirs)
        p.sync(); same(p, id)
        val s = p.state(id)
        assertTrue(ids(s).containsAll(listOf(mine.stroke.id, theirs.stroke.id))); assertEquals(5, s.strokes.size)
        assertEquals(1, s.images!!.size); assertFalse(LocalSession.isLocalPicture(s.images!![0].image))
        assertEquals(1, at(id).segments.count { it.text == "a hat" })
    }

    @Test fun erasedOnOneSideStaysGone() {
        val p = phone(); val id = p.make(); val page = p.state(id).currentPageId
        val a = ink(page); val b = ink(page); val c = ink(page)
        listOf(a, b, c).forEach { p.draw(id, it) }; p.sync()
        p.draw(id, StrokeErase(listOf(a.stroke.id))); there(id, StrokeErase(listOf(b.stroke.id)))
        p.sync(); same(p, id)
        assertEquals(setOf(c.stroke.id), ids(p.state(id)))
    }

    @Test fun theNewerNameAndPlaceWin() {
        val p = phone(); val id = p.make(); val page = p.state(id).currentPageId
        val im = picture(p, id, page); p.draw(id, ImageAdd(im)); p.sync()
        p.library.rename(id, "Older"); p.draw(id, ImageUpdate(im.id, x = 10.0))
        there(id, SessionUpdate(title = "Newer"), ImageUpdate(im.id, x = 20.0), later = 2000)
        p.sync(); same(p, id)
        assertEquals("Newer", p.state(id).title); assertEquals(20.0, p.state(id).images!![0].x, 0.0)
        Thread.sleep(2100)
        there(id, SessionUpdate(title = "Before")); Thread.sleep(5); p.library.rename(id, "Last")
        p.sync(); same(p, id); assertEquals("Last", p.state(id).title)
    }

    @Test fun inkOnAPageDeletedElsewhereBringsThePageBack() {
        val p = phone(); val id = p.make(); val second = Page(id("pg"), 0.75)
        p.draw(id, PageAdd(second)); p.sync()
        there(id, PageDelete(second.id)); Thread.sleep(5)
        val line = ink(second.id); p.draw(id, line)
        p.sync(); same(p, id)
        assertTrue(p.state(id).pages.any { it.id == second.id }); assertTrue(line.stroke.id in ids(p.state(id)))
    }

    @Test fun deletedThereAndChangedHereLaterComesBack() {
        val p = phone(); val id = p.make(); val page = p.state(id).currentPageId
        p.draw(id, ink(page)); p.sync()
        pc.delete(id, at(id).rev, home.computerId!!); Thread.sleep(5)
        p.draw(id, ink(page)); p.sync()
        assertNull(p.library.design(id)!!.deletedAt); same(p, id); assertEquals(2, at(id).strokes.size)
    }

    @Test fun changedHereAndDeletedThereLaterStaysInTheTrashWithTheChange() {
        val p = phone(); val id = p.make(); val page = p.state(id).currentPageId
        p.draw(id, ink(page)); p.sync()
        p.draw(id, ink(page)); Thread.sleep(5); pc.delete(id, at(id).rev, home.computerId!!)
        p.sync()
        assertNotNull(p.library.design(id)!!.deletedAt); assertEquals(2, p.state(id).strokes.size)
        assertTrue(pc.restore(id)); assertEquals("the change went into the Trash with it", 2, at(id).strokes.size)
        p.sync(); assertNull("taken out of the Trash there, it is back here", p.library.design(id)!!.deletedAt)
    }

    @Test fun deletedHereAndChangedThereComesBack() {
        val p = phone(); val id = p.make(); val page = p.state(id).currentPageId
        p.sync(); val line = ink(page); there(id, line); p.library.trash(id); p.sync()
        assertNull(p.library.design(id)!!.deletedAt); assertTrue(line.stroke.id in ids(p.state(id)))
    }

    @Test fun deleteRestoreAndDeleteForGoodReachTheComputer() {
        val p = phone(); val id = p.make(); p.sync()
        p.library.trash(id); p.sync(); assertTrue(pc.list().deleted.any { it.id == id })
        p.library.restore(id); p.sync(); assertTrue(pc.list().sessions.any { it.id == id }); same(p, id)
        p.library.trash(id); p.sync(); assertNotNull("deleted once is deleted", p.library.design(id)!!.deletedAt)
        p.library.forget(id); p.sync()
        assertTrue(pc.list().sessions.none { it.id == id })
        // the id stays on the list of deleted ones, the design itself is out of the Trash there too
        val trash = okhttp3.Request.Builder().url("${pairing.httpBase()}/api/trash").header("Authorization", "Bearer ${pairing.token}").build()
        assertFalse(id in OkHttpClient().newCall(trash).execute().use { it.body.string() })
        p.sync(); assertNull(p.library.design(id))
    }

    @Test fun deletedThereGoesToTheTrashHere() {
        val p = phone(); val id = p.make(); p.sync()
        pc.delete(id, at(id).rev, home.computerId!!); p.sync()
        assertNotNull(p.library.design(id)!!.deletedAt)
    }

    @Test fun aNewPhoneGetsEverythingWithItsPictures() {
        val p = phone(); val id = p.make(); val page = p.state(id).currentPageId
        p.draw(id, ink(page)); p.draw(id, ImageAdd(picture(p, id, page))); p.sync()
        val q = phone("b"); q.sync(); same(q, id)
        assertTrue(q.library.hasPicture(id, q.state(id).images!![0].image))
    }

    @Test fun nothingChangesOnASecondSync() {
        val p = phone(); val id = p.make(); p.draw(id, ink(p.state(id).currentPageId)); p.sync()
        val rev = at(id).rev; p.sync(); p.sync(); assertEquals(rev, at(id).rev)
    }

    @Test fun aDesignOfAnotherComputerNeverGoesOver() {
        val p = phone()
        val t = System.currentTimeMillis()
        val d = SyncRules.settleAt(Design(LocalSession.fresh(), t, t), Home("cmp_000000000000", "other", "Den"))
        p.library.add(d); p.sync()
        assertTrue(pc.list().sessions.none { it.id == d.id })
        val r = pc.push(d.id, SyncPush("x", "cmp_000000000000", 0, LocalSession.toImport(d.state), emptyList()))
        assertEquals(SyncApi.Push.OtherComputer, r)
    }

    /** Both sides changed, with a picture on its way: the app dies after 1, 2, 3 ... steps and is opened again. */
    @Test fun killedAnywhereItEndsTheSame() {
        var k = 0
        while (true) {
            val p = phone("k$k"); val id = p.make(); val page = p.state(id).currentPageId
            val first = ink(page); p.draw(id, first)
            if (k % 2 == 1) { p.sync(); there(id, ink(page), StrokeErase(listOf(first.stroke.id))) }
            p.draw(id, ink(page)); p.draw(id, ImageAdd(picture(p, id, page))); p.draw(id, ink(page)); p.library.rename(id, "Cap")
            p.lives = k
            val died = runCatching { p.sync() }.isFailure
            p.restart()
            // it is drawn on before the computer is there again
            val late = ink(page); p.draw(id, late)
            p.sync(); same(p, id)
            val s = at(id)
            assertEquals("killed after $k steps", if (k % 2 == 1) 4 else 4, s.strokes.size)
            assertEquals(1, s.images.orEmpty().size); assertEquals("Cap", s.title); assertTrue(late.stroke.id in ids(s))
            assertTrue("the picture is on the phone", p.library.hasPicture(id, p.state(id).images!![0].image))
            pc.delete(id, s.rev, home.computerId!!); pc.forget(id)
            if (!died && k > 4) break
            k++
            assertTrue("never got through", k < 80)
        }
        println("killed at $k steps")
        assertTrue(k > 10)
    }

    /** The first meeting of two sides, after a kill between drawing and the whole save. */
    @Test fun changesWrittenDownButNotSavedStillGoOver() {
        val p = phone(); val id = p.make(); val page = p.state(id).currentPageId
        val line = ink(page)
        p.library.store.append(id, DesignChange(1, "op_" + id("z").drop(2), System.currentTimeMillis(), line, true))
        p.restart(); p.sync(); same(p, id); assertTrue(line.stroke.id in ids(at(id)))
    }
}
