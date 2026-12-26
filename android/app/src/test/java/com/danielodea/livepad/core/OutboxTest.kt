package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.LiveSet
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.PageAdd
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.Send
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.StrokeErase
import org.junit.Assert.assertEquals
import org.junit.Test

class OutboxTest {
    private fun add(id: String) = StrokeAdd(Stroke(id, "p", "pen", "#000000", 2.0, listOf(Point(0.0, 0.0, 1.0, 0))))

    @Test fun queuedWhileOfflineThenFlushedInOrder() {
        val o = Outbox()
        o.enqueue(add("a")); o.enqueue(add("b"))
        assertEquals(listOf(add("a"), add("b")), o.toSend())
    }

    @Test fun idempotentOpsStayUntilEchoed() {
        val o = Outbox()
        o.enqueue(add("a"))
        o.sendAll()
        assertEquals(0, o.toSend().size)
        assertEquals(1, o.unacked().size)
        o.onEcho(add("a"))
        assertEquals(0, o.unacked().size)
    }

    @Test fun reconnectResendsUnacked() {
        val o = Outbox()
        o.enqueue(add("a")); o.enqueue(add("b"))
        o.sendAll()
        o.onEcho(add("a"))
        o.onReconnect()
        assertEquals(listOf(add("b")), o.toSend())
    }

    @Test fun nonIdempotentDroppedOnceSent() {
        val o = Outbox()
        o.enqueue(Send()); o.enqueue(LiveSet(true))
        o.sendAll()
        o.onReconnect()
        assertEquals(0, o.toSend().size)
    }

    @Test fun keysMatchByContentId() {
        assertEquals(Outbox.key(StrokeErase(listOf("b", "a"))), Outbox.key(StrokeErase(listOf("a", "b"))))
        assertEquals("page.add:p2", Outbox.key(PageAdd(Page("p2", 1.0))))
    }

    /** Round 5 P: a day of drawing on a train is more than any limit. */
    @Test fun nothingIsDroppedForBeingOld() {
        val o = Outbox()
        repeat(5000) { o.enqueue(add("s$it")) }
        assertEquals(5000, o.toSend().size)
    }

    @Test fun nothingOvertakesAPictureThatStillHasToBeUploaded() {
        val o = Outbox()
        val im = com.danielodea.livepad.protocol.PlacedImage("im_1", "p", "local/pic_1.jpg", 1.0, 1.0, 1.0, 1.0, 0.0, 0, 0)
        o.enqueue(add("a")); o.enqueue(com.danielodea.livepad.protocol.ImageAdd(im)); o.enqueue(add("b"))
        assertEquals(listOf(add("a")), o.ready().map { it.msg })
        org.junit.Assert.assertTrue(o.blocked())
        o.settle(o.pending().map { p -> if (p.message() is com.danielodea.livepad.protocol.ImageAdd) com.danielodea.livepad.protocol.SyncOp(p.id, p.t, com.danielodea.livepad.protocol.ImageAdd(im.copy(image = "images/x.jpg"))) else p })
        assertEquals(3, o.ready().size)
        org.junit.Assert.assertFalse(o.blocked())
    }

    @Test fun cancelTakesBackOnlyWhatHasNotLeft() {
        val o = Outbox()
        val a = o.enqueue(add("a")); val b = o.enqueue(add("b"))
        o.markSent(listOf(a))
        org.junit.Assert.assertFalse(o.cancel(listOf(a, b)))
        assertEquals(2, o.size())
        org.junit.Assert.assertTrue(o.cancel(listOf(b)))
        assertEquals(1, o.size())
    }

    @Test fun aPictureMovedTwiceIsSaidBackTwice() {
        val o = Outbox()
        val m = com.danielodea.livepad.protocol.ImageUpdate("im_1", x = 5.0)
        o.enqueue(m); o.enqueue(m.copy(x = 9.0)); o.sendAll()
        o.onEcho(m); assertEquals(1, o.size())
        o.onEcho(m.copy(x = 9.0)); assertEquals(0, o.size())
    }
}

private fun Outbox.sendAll() = markSent(pending().map { it.id })

class OutboxReconcileTest {
    private fun add(id: String) = StrokeAdd(Stroke(id, "p", "pen", "#000000", 2.0, listOf(Point(0.0, 0.0, 1.0, 0))))

    @Test fun stateAfterReconnectAcksWhatTheServerAlreadyHas() {
        val o = Outbox()
        o.enqueue(add("a")); o.enqueue(add("b")); o.enqueue(StrokeErase(listOf("x"))); o.enqueue(PageAdd(Page("p2", 1.0)))
        o.sendAll()
        val st = com.danielodea.livepad.protocol.SessionState(
            id = "s", pages = listOf(Page("p", 1.0), Page("p2", 1.0)), strokes = listOf(add("a").stroke),
        )
        o.reconcile(st)
        o.onReconnect()
        // a is in state, x is already gone, p2 exists: only b remains.
        assertEquals(listOf(add("b")), o.toSend())
    }
}

class OutboxV11Test {
    @org.junit.Test fun pageDeleteAndSelectionRemoveQueueUntilTheStateShowsThem() {
        val o = Outbox()
        o.enqueue(com.danielodea.livepad.protocol.PageDelete("p2"))
        o.enqueue(com.danielodea.livepad.protocol.SelectionRemove("sel1"))
        o.enqueue(com.danielodea.livepad.protocol.PageRename("p1", "Logo"))
        o.sendAll()
        org.junit.Assert.assertEquals(3, o.size())
        val st = com.danielodea.livepad.protocol.SessionState(id = "s",
            pages = listOf(com.danielodea.livepad.protocol.Page("p1", 0.75, title = "Logo")), currentPageId = "p1")
        o.reconcile(st)
        org.junit.Assert.assertEquals(0, o.size())
    }
}
