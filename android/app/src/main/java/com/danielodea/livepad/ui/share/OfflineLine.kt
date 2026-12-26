package com.danielodea.livepad.ui.share

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.OfflineStatus
import com.danielodea.livepad.net.ConnState
import kotlinx.coroutines.delay

/** Grace before "Connecting…" shows, so a quick connect does not flash a line. */
private const val SHOW_AFTER_MS = 2000L

/**
 * What there is to say about a computer that does not answer, and its one action. [urgent]: he has to do
 * something, or something he asked for waits; that gets the lane. The rest is behind the sync icon.
 */
data class OfflineLine(val text: String, val action: Action?, val urgent: Boolean) {
    enum class Action { RETRY, PAIR_AGAIN }
}

/**
 * When not connected: which case it is (the computer is not reachable at its address or name, the server
 * refused the token, or reconnecting in n s), the strokes waiting to be sent, and one action. Null when connected,
 * unpaired (then the options area says what needs a computer, ui/local/NeedsComputer.kt) or still inside the connecting grace.
 */
@Composable
fun rememberOfflineLine(graph: AppGraph, paired: Boolean): OfflineLine? {
    val conn by graph.client.conn.collectAsState()
    val failure by graph.client.failure.collectAsState()
    val retryAt by graph.client.retryAtMono.collectAsState()
    var now by remember { mutableLongStateOf(graph.client.mono()) }
    var since by remember { mutableStateOf<Long?>(null) }
    LaunchedEffect(conn == ConnState.CONNECTED, paired) {
        if (conn == ConnState.CONNECTED || !paired) { since = null; return@LaunchedEffect }
        since = since ?: graph.client.mono()
        while (true) {
            now = graph.client.mono()
            delay(500)
        }
    }
    val apart by graph.client.apart.collectAsState()
    if (!paired || apart) return null
    val waiting = remember(now) { graph.client.outbox.toSend() + graph.client.outbox.unacked() }
    val pending = remember(waiting) { OfflineStatus.pendingStrokes(waiting) }
    val sendWaits = remember(waiting) { OfflineStatus.sendWaits(waiting) }
    val status = OfflineStatus.of(conn == ConnState.CONNECTED, failure, retryAt, now, pending) ?: return null
    if (status.kind == OfflineStatus.Kind.CONNECTING && now - (since ?: now) < SHOW_AFTER_MS) return null

    val headline = when (status.kind) {
        OfflineStatus.Kind.CONNECTING -> stringResource(R.string.offline_connecting)
        OfflineStatus.Kind.UNREACHABLE -> stringResource(R.string.offline_unreachable)
        OfflineStatus.Kind.TOKEN_REFUSED -> stringResource(R.string.offline_token)
        OfflineStatus.Kind.RECONNECTING -> stringResource(R.string.offline_reconnecting)
    }
    val parts = buildList {
        add(headline)
        // what waits comes before the countdown: that nothing is lost matters more than the next try
        if (status.pending > 0) add(pluralStringResource(R.plurals.offline_pending, status.pending, status.pending))
        if (sendWaits) add(stringResource(R.string.offline_send_waits))
        if (status.kind != OfflineStatus.Kind.TOKEN_REFUSED) status.retryInS?.let { add(stringResource(R.string.offline_retry_fmt, it)) }
    }
    val action = when (status.kind) {
        OfflineStatus.Kind.TOKEN_REFUSED -> OfflineLine.Action.PAIR_AGAIN
        OfflineStatus.Kind.CONNECTING -> null
        else -> OfflineLine.Action.RETRY
    }
    return OfflineLine(parts.joinToString(" · "), action, urgent = sendWaits || status.kind == OfflineStatus.Kind.TOKEN_REFUSED)
}
