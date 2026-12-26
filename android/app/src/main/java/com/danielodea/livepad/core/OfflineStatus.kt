package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.Send
import com.danielodea.livepad.protocol.StrokeAdd
import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

/** Why the last connection attempt failed. */
enum class LinkFailure {
    /** Nothing answered at the Mac's address or name (refused, no route, unknown name, timeout). */
    UNREACHABLE,
    /** The server answered and refused the pairing token. */
    TOKEN_REFUSED,
    /** The link was up and dropped, or failed some other way. */
    DROPPED;

    companion object {
        fun classify(httpCode: Int?, error: Throwable?): LinkFailure = when {
            httpCode == 401 || httpCode == 403 -> TOKEN_REFUSED
            error is ConnectException || error is UnknownHostException ||
                error is SocketTimeoutException || error is NoRouteToHostException -> UNREACHABLE
            error is IOException && error.message?.contains("Failed to connect", ignoreCase = true) == true -> UNREACHABLE
            else -> DROPPED
        }
    }
}

/**
 * When to stop trying by itself: the computer refused this phone's key twice since it last took it, so it was unpaired
 * there (round 8). Twice, because the first may have been another computer that has the old address now.
 */
class Refusals {
    private var n = 0

    /** True when there should be no next try. */
    fun failed(why: LinkFailure): Boolean = why == LinkFailure.TOKEN_REFUSED && ++n >= 2

    fun reset() { n = 0 }
}

/** What the offline banner says: which case it is, when the next try is, and how many strokes wait to go. */
data class OfflineStatus(val kind: Kind, val retryInS: Int?, val pending: Int) {
    enum class Kind { CONNECTING, UNREACHABLE, TOKEN_REFUSED, RECONNECTING }

    companion object {
        fun of(connected: Boolean, failure: LinkFailure?, retryAtMs: Long?, nowMs: Long, pending: Int): OfflineStatus? {
            if (connected) return null
            val kind = when (failure) {
                null -> Kind.CONNECTING
                LinkFailure.UNREACHABLE -> Kind.UNREACHABLE
                LinkFailure.TOKEN_REFUSED -> Kind.TOKEN_REFUSED
                LinkFailure.DROPPED -> Kind.RECONNECTING
            }
            val retry = retryAtMs?.let { ((it - nowMs).coerceAtLeast(0) + 999) / 1000 }?.toInt()
            return OfflineStatus(kind, retry, pending)
        }

        /** Strokes in the outbox that the server has not confirmed. */
        fun pendingStrokes(outbox: List<ClientMessage>): Int = outbox.count { it is StrokeAdd }

        /** Send was tapped and has not gone yet. */
        fun sendWaits(outbox: List<ClientMessage>): Boolean = outbox.any { it is Send }
    }
}
