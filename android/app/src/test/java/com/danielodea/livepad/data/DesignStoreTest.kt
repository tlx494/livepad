package com.danielodea.livepad.data

import com.danielodea.livepad.core.Design
import com.danielodea.livepad.core.DesignChange
import com.danielodea.livepad.core.Home
import com.danielodea.livepad.core.LocalSession
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class Killed : RuntimeException("killed")

class DesignStoreTest {
    @get:Rule val tmp = TemporaryFolder()
    private val id = "ses_aaaaaaaaaaaa"

    private fun stroke(id: String, t: Long = 1000) =
        Stroke(id, "pg_1", "pen", "#1A1A1A", 3.0, listOf(Point(10.0, 20.0, 0.5, t), Point(60.0, 80.0, 0.6, t + 16)))

    private fun design(vararg strokes: String, seq: Long = 0) =
        Design(LocalSession.fresh(0.75, id, "pg_1").copy(title = "Hat", strokes = strokes.map { stroke(it) }), 1, 2, seq = seq)

    private fun change(seq: Long, stroke: String, queue: Boolean = false) = DesignChange(seq, "op_$seq", 5000 + seq, StrokeAdd(stroke(stroke)), queue)

    @Test fun aDesignComesBackAsItWasSaved() {
        val s = DesignStore(tmp.root)
        s.save(design("a", "b"))
        assertEquals(design("a", "b"), DesignStore(tmp.root).get(id))
        assertEquals(listOf(id), s.ids())
    }

    @Test fun aChangeIsThereAtOnceAndOnlyOnce() {
        val s = DesignStore(tmp.root)
        s.save(design("a"))
        s.append(id, change(1, "b", queue = true))
        val back = DesignStore(tmp.root).get(id)!!
        assertEquals(listOf("a", "b"), back.state.strokes.map { it.id })
        assertEquals(listOf("op_1"), back.pending.map { it.id })
        assertEquals(1, back.seq)
        // the design that is then written holds it, so the line goes; one made meanwhile stays
        s.append(id, change(2, "c"))
        s.save(back)
        val again = DesignStore(tmp.root).get(id)!!
        assertEquals(listOf("a", "b", "c"), again.state.strokes.map { it.id })
        assertEquals(1, again.pending.size)
    }

    @Test fun aLineCutOffByAKillLosesOnlyItself() {
        val s = DesignStore(tmp.root)
        s.save(design("a"))
        s.append(id, change(1, "b"))
        File(tmp.root, "$id/changes.jsonl").appendText("{\"seq\":2,\"id\":\"op_")
        s.append(id, change(3, "c"))
        assertEquals(listOf("a", "b", "c"), DesignStore(tmp.root).get(id)!!.state.strokes.map { it.id })
    }

    @Test fun aKillAtAnyStepOfASaveLeavesTheOldOrTheNewDesign() {
        val steps = ArrayList<String>()
        DesignStore(tmp.newFolder()) { steps += it }.also { it.save(design("a")); steps.clear(); it.save(design("a", "b", seq = 1)) }
        assertTrue(steps.size > 4)
        for (at in steps.indices) {
            val root = tmp.newFolder()
            DesignStore(root).apply { save(design("a")); append(id, change(1, "b")) }
            var n = 0
            runCatching { DesignStore(root) { if (n++ == at) throw Killed() }.save(design("a", "b", seq = 1)) }
            val after = DesignStore(root)
            assertEquals("killed at ${steps[at]}", listOf("a", "b"), after.get(id)!!.state.strokes.map { it.id })
            assertEquals("killed at ${steps[at]}", 1, after.metas().size)
            after.save(design("a", "b", "c", seq = 2))
            assertEquals(3, after.get(id)!!.state.strokes.size)
        }
    }

    @Test fun theGalleryLineFollowsTheDesign() {
        val s = DesignStore(tmp.root)
        s.save(design("a"))
        assertEquals("Hat", s.metas().single().title)
        // a kill after the design and before its line: the line belongs to an older file and is made again
        val old = File(tmp.root, "$id/meta.json").readText()
        s.save(design("a").copy(state = design("a").state.copy(title = "Hat on a robot"), home = Home("pc_1")))
        File(tmp.root, "$id/meta.json").writeText(old)
        assertEquals("Hat on a robot", DesignStore(tmp.root).metas().single().title)
        File(tmp.root, "$id/meta.json").delete()
        assertEquals("pc_1", DesignStore(tmp.root).metas().single().home?.computerId)
    }

    @Test fun aDesignThatCannotBeReadIsLeftAlone() {
        val s = DesignStore(tmp.root)
        s.save(design("a"))
        val f = File(tmp.root, "$id/design.json")
        f.writeText("{\"state\":")
        assertEquals(DesignStore.Loaded.Broken, s.load(id))
        assertTrue(s.metas().isEmpty())
        assertEquals("{\"state\":", f.readText())
        assertEquals(DesignStore.Loaded.Missing, s.load("ses_bbbbbbbbbbbb"))
    }

    @Test fun picturesStayInsideTheFolder() {
        val s = DesignStore(tmp.root)
        s.save(design("a"))
        assertTrue(s.putFile(id, "refs/im_1.jpg", byteArrayOf(1, 2)))
        assertEquals(2, s.file(id, "refs/im_1.jpg")!!.length())
        assertNull(s.file(id, "../../other"))
        assertNull(s.file(id, "/etc/x"))
        assertFalse(s.putFile(id, "refs/../../x", byteArrayOf(1)))
    }

    @Test fun deletedForGoodTakesTheFolder() {
        val s = DesignStore(tmp.root)
        s.save(design("a"))
        s.putFile(id, "local/pic.jpg", byteArrayOf(1))
        s.remove(id)
        assertTrue(s.ids().isEmpty())
        assertFalse(File(tmp.root, id).exists())
        File(tmp.root, ".gone-x/files").mkdirs()
        s.sweep()
        assertFalse(File(tmp.root, ".gone-x").exists())
        assertNotNull(s.root)
    }
}
