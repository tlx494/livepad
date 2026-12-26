package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class OfflineStatusTest {
    @Test fun connectedHasNoStatus() {
        assertNull(OfflineStatus.of(connected = true, failure = null, retryAtMs = null, nowMs = 0, pending = 3))
    }

    @Test fun refusedTokenWins() {
        val s = OfflineStatus.of(false, LinkFailure.TOKEN_REFUSED, retryAtMs = 5000, nowMs = 1000, pending = 2)!!
        assertEquals(OfflineStatus.Kind.TOKEN_REFUSED, s.kind)
        assertEquals(2, s.pending)
    }

    @Test fun unreachableCountsDownToRetryRoundingUp() {
        val s = OfflineStatus.of(false, LinkFailure.UNREACHABLE, retryAtMs = 4100, nowMs = 1000, pending = 0)!!
        assertEquals(OfflineStatus.Kind.UNREACHABLE, s.kind)
        assertEquals(4, s.retryInS)
    }

    @Test fun lostLinkWithoutKnownCauseIsReconnecting() {
        val s = OfflineStatus.of(false, LinkFailure.DROPPED, retryAtMs = 1000, nowMs = 1000, pending = 1)!!
        assertEquals(OfflineStatus.Kind.RECONNECTING, s.kind)
        assertEquals(0, s.retryInS)
    }

    @Test fun firstConnectIsConnecting() {
        val s = OfflineStatus.of(false, null, retryAtMs = null, nowMs = 0, pending = 0)!!
        assertEquals(OfflineStatus.Kind.CONNECTING, s.kind)
        assertNull(s.retryInS)
    }

    @Test fun classifiesFailures() {
        assertEquals(LinkFailure.TOKEN_REFUSED, LinkFailure.classify(401, null))
        assertEquals(LinkFailure.TOKEN_REFUSED, LinkFailure.classify(403, null))
        assertEquals(LinkFailure.UNREACHABLE, LinkFailure.classify(null, java.net.ConnectException("refused")))
        assertEquals(LinkFailure.UNREACHABLE, LinkFailure.classify(null, java.net.UnknownHostException("x.local")))
        assertEquals(LinkFailure.UNREACHABLE, LinkFailure.classify(null, java.net.SocketTimeoutException("t")))
        assertEquals(LinkFailure.UNREACHABLE, LinkFailure.classify(null, java.net.NoRouteToHostException("r")))
        assertEquals(LinkFailure.DROPPED, LinkFailure.classify(null, java.io.EOFException()))
        assertEquals(LinkFailure.DROPPED, LinkFailure.classify(500, null))
    }

    @Test fun pendingCountsOnlyStrokes() {
        val st = com.danielodea.livepad.protocol.Stroke("s1", "p", "pen", "#000000", 2.0, emptyList())
        val msgs = listOf(
            com.danielodea.livepad.protocol.StrokeAdd(st),
            com.danielodea.livepad.protocol.StrokeAdd(st.copy(id = "s2")),
            com.danielodea.livepad.protocol.PageSelect("p"),
        )
        assertEquals(2, OfflineStatus.pendingStrokes(msgs))
        assertEquals(false, OfflineStatus.sendWaits(msgs))
        assertEquals(true, OfflineStatus.sendWaits(msgs + com.danielodea.livepad.protocol.Send()))
    }

    @Test fun aComputerThatUnpairedThisPhoneIsAskedTwiceAndThenLeftAlone() {
        val r = Refusals()
        assertEquals(false, r.failed(LinkFailure.TOKEN_REFUSED))
        assertEquals(false, r.failed(LinkFailure.UNREACHABLE)) // its other address
        assertEquals(true, r.failed(LinkFailure.TOKEN_REFUSED))
        r.reset()
        repeat(20) { assertEquals(false, r.failed(LinkFailure.UNREACHABLE)) }
        assertEquals(false, r.failed(LinkFailure.TOKEN_REFUSED))
    }
}
