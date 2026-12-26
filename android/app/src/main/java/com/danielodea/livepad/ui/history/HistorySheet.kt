package com.danielodea.livepad.ui.history

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import kotlinx.coroutines.launch
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.History
import com.danielodea.livepad.net.Api
import com.danielodea.livepad.protocol.Round
import com.danielodea.livepad.ui.rememberBitmap
import com.danielodea.livepad.ui.share.Thumb
import com.danielodea.livepad.ui.theme.LP
import java.text.DateFormat
import java.util.Date

private const val PAGE_SIZE = 30

/**
 * Every round of the current page, newest first. Tap an option to put it under the ink; Refine on each.
 * The strength slider for the option under the ink sits on top and is always there (disabled with none),
 * so nothing moves when a pick appears.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HistorySheet(graph: AppGraph, onClose: () -> Unit) {
    val state by graph.session.state.collectAsState()
    val st = state ?: return
    val pageId = st.currentPageId
    val page = st.pages.firstOrNull { it.id == pageId }
    var fetched by remember(st.id, pageId) { mutableStateOf<List<Round>>(emptyList()) }
    var more by remember(st.id, pageId) { mutableStateOf(true) }
    var failed by remember(st.id, pageId) { mutableStateOf(false) }
    var loading by remember(st.id, pageId) { mutableStateOf(false) }

    suspend fun loadMore() {
        if (loading || !more) return
        loading = true
        failed = false
        val before = fetched.minOfOrNull { it.t }
        when (val r = graph.api.rounds(st.id, pageId, PAGE_SIZE, before)) {
            is Api.Result.Ok -> { fetched = History.merge(fetched, r.value); more = r.value.size >= PAGE_SIZE }
            else -> failed = true
        }
        loading = false
    }
    LaunchedEffect(st.id, pageId) { loadMore() }
    val scope = rememberCoroutineScope()

    val live = st.rounds.filter { it.pageId == pageId }
    val picked = page?.underlay?.optionId
    val merged = History.merge(fetched, live)
    val items = History.build(merged, picked)
    val listState = rememberLazyListState()
    val atEnd by remember { derivedStateOf { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index == listState.layoutInfo.totalItemsCount - 1 } }
    LaunchedEffect(atEnd) { if (atEnd && !failed) loadMore() }

    ModalBottomSheet(onDismissRequest = onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = LP.surface2, shape = com.danielodea.livepad.ui.share.SheetShape) {
        Column(Modifier.navigationBarsPadding()) {
            Text(stringResource(R.string.feat_history), style = MaterialTheme.typography.titleMedium, color = LP.ink,
                modifier = Modifier.padding(horizontal = 16.dp))
            HorizontalDivider(color = LP.barLine)
            if (failed) Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.feat_failed), color = LP.warn, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                TextButton(onClick = { scope.launch { loadMore() } }) { Text(stringResource(R.string.feat_retry), color = LP.accent) }
            } else if (items.isEmpty() && loading) {
                CircularProgressIndicator(Modifier.padding(16.dp).size(20.dp), strokeWidth = 2.dp, color = LP.textDim)
            } else if (items.isEmpty()) {
                Text(stringResource(R.string.history_empty), color = LP.inkDim, modifier = Modifier.padding(16.dp))
            }
            LazyColumn(state = listState, modifier = Modifier.fillMaxWidth().heightIn(max = 600.dp)) {
                items(items, key = { it.roundId }) { item -> RoundRow(graph, st, item, merged.firstOrNull { it.id == item.roundId }, onClose) }
            }
        }
    }
}

@Composable
private fun RoundRow(graph: AppGraph, st: com.danielodea.livepad.protocol.SessionState, item: History.Item, round: Round?, onClose: () -> Unit) {
    val mode = when (item.mode) {
        "refine" -> stringResource(R.string.history_mode_refine)
        "inpaint" -> stringResource(R.string.history_mode_inpaint)
        else -> stringResource(R.string.history_mode_live)
    }
    val time = remember(item.t) { DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(item.t)) }
    Column(Modifier.fillMaxWidth().padding(vertical = LP.gapS)) {
        Row(Modifier.padding(horizontal = 16.dp)) {
            Text("$mode · $time", style = MaterialTheme.typography.bodySmall, color = LP.inkDim)
            if (item.options.any { it.picked }) {
                Text(" · " + stringResource(R.string.history_under), style = MaterialTheme.typography.bodySmall, color = LP.accent, maxLines = 1)
            }
        }
        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = LP.gapXs),
            horizontalArrangement = Arrangement.spacedBy(LP.gapM),
        ) {
            items(item.options, key = { it.option.id }) { e ->
                val url = graph.session.imageUrl(st, e.option.image)
                val bmp by rememberBitmap(graph.images, url)
                Column(Modifier.width(112.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(Modifier.size(112.dp).clickable { if (!e.picked) graph.session.pickOption(e.option.id, round) }) {
                        Thumb(bmp, marked = e.picked, modifier = Modifier.size(112.dp))
                    }
                    // the refined picture comes into the strip, under this sheet
                    TextButton(onClick = { graph.session.refineOption(e.option.id); onClose() }, modifier = Modifier.heightIn(min = LP.target),
                        contentPadding = PaddingValues(horizontal = LP.gapS)) {
                        Text(stringResource(R.string.history_refine), style = MaterialTheme.typography.labelSmall, color = LP.ink)
                    }
                }
            }
        }
    }
}
