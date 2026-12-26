package com.danielodea.livepad.ui.share

import com.danielodea.livepad.ui.kit.OutlineButton
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.net.ConnState
import com.danielodea.livepad.ui.kit.LpIconButton
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.local.NotePopover
import com.danielodea.livepad.ui.theme.LP
import kotlinx.coroutines.delay

/**
 * The one sign about sync: there only while this phone and its computer are not level. Nothing is shown when all
 * is well, or with no computer paired. A tap says it in words. [instead]: what stands in its place the rest of
 * the time; it then shows only for a computer that is away, so nothing in the bar moves while designs go over.
 */
@Composable
fun SyncIcon(graph: AppGraph, instead: (@Composable () -> Unit)? = null) {
    val paired by graph.session.paired.collectAsState()
    val conn by graph.client.conn.collectAsState()
    val apart by graph.client.apart.collectAsState()
    val busy by graph.syncer.busy.collectAsState()
    val items by graph.library.items.collectAsState()
    val computer by graph.syncer.computer.collectAsState()
    val away = paired && conn != ConnState.CONNECTED && !apart
    // a quick connect or a small push does not flash a sign
    var shown by remember { mutableStateOf(false) }
    val now = away || busy
    LaunchedEffect(now) { if (now) delay(if (busy) GRACE_MS else GRACE_MS * 2); shown = now }
    if (!paired || !shown || (instead != null && !away)) { instead?.invoke(); return }
    var open by remember { mutableStateOf(false) }
    val waiting = items.orEmpty().count { it.pending > 0 && it.home != null }
    val name = graph.commands.nameOf(computer ?: com.danielodea.livepad.core.Home())
    val line = rememberOfflineLine(graph, paired)?.takeIf { away }
    val words = when {
        line?.action == OfflineLine.Action.PAIR_AGAIN -> stringResource(R.string.offline_token)
        !away -> stringResource(R.string.sync_busy_fmt, name)
        waiting > 0 -> androidx.compose.ui.res.pluralStringResource(R.plurals.sync_waiting, waiting, waiting, name)
        else -> stringResource(R.string.sync_away_fmt, name)
    }
    Box {
        LpIconButton(if (away) LpIcons.offline else LpIcons.refresh, words, tint = LP.textDim) { open = true }
        if (open) NotePopover(words, onDismiss = { open = false }) {
            if (line?.action == OfflineLine.Action.RETRY) OutlineButton(stringResource(R.string.feat_retry), accent = true) { graph.client.retryNow() }
        }
    }
}

private const val GRACE_MS = 1500L
