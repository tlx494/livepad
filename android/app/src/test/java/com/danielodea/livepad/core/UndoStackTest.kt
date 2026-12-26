package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.ImageUpdate
import com.danielodea.livepad.protocol.InkLayer
import com.danielodea.livepad.protocol.LayerRestore
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.StrokeErase
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UndoStackTest {
    private val st = SessionState("ses_1")
    private fun s(id: String, page: String = "p1") = Stroke(id, page, "pen", "#000000", 3.0, listOf(Point(0.0, 0.0, 1.0, 0)))
    private fun im(id: String, x: Double = 1.0) = PlacedImage(id, "p1", "images/a.jpg", x, 1.0, 10.0, 10.0, 0.0, 0, 0)
    private fun add(vararg ids: String) = UndoStack.Action.Add(ids.map { s(it) })
    private val gone: (List<String>) -> Boolean = { false }
    private val stays: (List<String>) -> Boolean = { true }

    @Test fun emptyStackCannotUndoOrRedo() {
        val u = UndoStack()
        assertFalse(u.canUndo); assertFalse(u.canRedo)
        assertNull(u.undo(st, true, gone)); assertNull(u.redo(st, true))
    }

    @Test fun whatNeverLeftIsSimplyNotSent() {
        val u = UndoStack()
        u.record(add("a"), listOf("op_1"))
        val asked = ArrayList<String>()
        val e = u.undo(st, false) { asked += it; true }!!
        assertEquals(UndoStack.Way.CANCEL, e.way)
        assertEquals(listOf("op_1"), asked)
        assertEquals(listOf(StrokeErase(listOf("a"))), e.ops)
        val again = u.redo(st, false)!!
        assertTrue(again.again)
        assertEquals("the computer never heard of it, so the old id is good", listOf(StrokeAdd(s("a"))), again.ops)
    }

    @Test fun theComputerIsAskedForWhatItHeardLive() {
        val u = UndoStack()
        u.record(add("a"), listOf("op_1"), live = true)
        assertEquals(UndoStack.Way.ASK, u.undo(st, true, gone)!!.way)
        assertEquals(UndoStack.Way.ASK, u.redo(st, true)!!.way)
    }

    /** The computer ignores an id it has seen erased, so erased ink comes back as new ink. */
    @Test fun erasedInkComesBackUnderANewIdAfterASync() {
        val u = UndoStack()
        u.record(add("a"), live = true)
        u.record(UndoStack.Action.Erase(listOf(s("a"))), live = true)
        u.plain()
        val back = u.undo(st, true, gone)!!
        assertEquals(UndoStack.Way.PLAIN, back.way)
        val id = (back.ops.single() as StrokeAdd).stroke.id
        assertNotEquals("a", id)
        assertEquals("the step before it follows the new id", listOf(StrokeErase(listOf(id))), u.undo(st, true, gone)!!.ops)
    }

    @Test fun aPictureGoesBackWhereItWas() {
        val u = UndoStack()
        u.record(UndoStack.Action.Place(listOf(im("i")), listOf(im("i", 50.0))), listOf("op"))
        assertEquals(listOf(ImageUpdate("i", x = 1.0)), u.undo(st, false, stays)!!.ops)
        assertEquals(listOf(ImageUpdate("i", x = 50.0)), u.redo(st, false)!!.ops)
    }

    @Test fun clearPageIsOneStepWithItsPictures() {
        val u = UndoStack()
        u.record(UndoStack.Action.Erase(listOf(s("a")), listOf(im("i"))), listOf("op"))
        assertEquals(2, u.undo(st, false, stays)!!.ops.size)
        assertEquals(listOf(StrokeErase(listOf("a"), listOf("i"))), u.redo(st, false)!!.ops)
    }

    @Test fun aMergeTheComputerHoldsCannotBeUndoneOnceTheStacksDiffer() {
        val u = UndoStack()
        val layer = InkLayer("ly_p1_1", "p1", 1, 0)
        u.record(UndoStack.Action.Merge(layer, listOf("a")), listOf("op"), live = true)
        u.plain()
        assertFalse(u.canUndo)
        u.record(UndoStack.Action.Merge(layer, listOf("a")), listOf("op"))
        assertEquals(listOf(LayerRestore(layer, listOf("a"))), u.undo(st, false, stays)!!.ops)
    }

    @Test fun newActionClearsRedo() {
        val u = UndoStack()
        u.record(add("a")); u.undo(st, false, stays); u.record(add("b"))
        assertFalse(u.canRedo)
    }

    /** Round 4 X: undo on page 2 took a line off page 1 without showing it. */
    @Test fun saysWhichPageTheNextStepIsOn() {
        val u = UndoStack()
        assertNull(u.undoPage)
        u.record(add("a"))
        u.record(UndoStack.Action.Erase(listOf(s("b", "p2"))))
        assertEquals("p2", u.undoPage)
        u.undo(st, false, stays)
        assertEquals("p1", u.undoPage)
        assertEquals("p2", u.redoPage)
    }

    @Test fun depthIsCapped() {
        val u = UndoStack(maxDepth = 2)
        repeat(5) { u.record(add("x$it")) }
        assertEquals(listOf(StrokeErase(listOf("x4"))), u.undo(st, false, stays)!!.ops)
        assertEquals(listOf(StrokeErase(listOf("x3"))), u.undo(st, false, stays)!!.ops)
        assertNull(u.undo(st, false, stays))
    }
}
