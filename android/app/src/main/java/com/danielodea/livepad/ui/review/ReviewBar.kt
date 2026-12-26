package com.danielodea.livepad.ui.review

import android.text.format.DateFormat
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.FeedbackSign
import com.danielodea.livepad.core.ReviewSets
import com.danielodea.livepad.core.Verdict
import com.danielodea.livepad.net.ConnState
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.ReviewAi
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.OutlineButton
import com.danielodea.livepad.ui.kit.StatusDot
import com.danielodea.livepad.ui.rememberBitmap
import com.danielodea.livepad.ui.theme.LP
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Date

/** The set the open page belongs to, when it is one of the pictures the AI put up. */
fun reviewSet(state: SessionState?): String? = state?.let { ReviewSets.current(it) }

/**
 * Round 7: stands where the options are while a picture the AI put up is open. The pictures of the set, his answer
 * to this one, where the feedback is, and what the AI says about it.
 */
@Composable
fun ReviewBar(graph: AppGraph, state: SessionState, setId: String, vertical: Boolean, modifier: Modifier = Modifier) {
    val page = ReviewSets.page(state, state.currentPageId) ?: return
    val conn by graph.client.conn.collectAsState()
    if (vertical) Row(modifier.fillMaxHeight()) {
        Column(Modifier.fillMaxHeight().width(SIDE).background(LP.surface).verticalScroll(rememberScrollState()).padding(LP.gapM), verticalArrangement = Arrangement.spacedBy(LP.gapS)) {
            Pictures(graph, state, setId)
            Answers(graph, state, page, stacked = true)
            Signs(state, page, conn == ConnState.CONNECTED)
        }
    } else Column(modifier.fillMaxWidth().background(LP.surface)) {
        Column(Modifier.padding(horizontal = LP.gapL, vertical = LP.gapS), verticalArrangement = Arrangement.spacedBy(LP.gapXs)) {
            Pictures(graph, state, setId)
            Answers(graph, state, page, stacked = false)
            Signs(state, page, conn == ConnState.CONNECTED)
        }
    }
}

private val SIDE = 232.dp
private val THUMB_W = 72.dp
private val THUMB_H = 52.dp
/** Long enough to see the tick before the next picture comes. */
private const val NEXT_MS = 450L

@Composable
private fun Pictures(graph: AppGraph, state: SessionState, setId: String) {
    val pages = ReviewSets.pages(state, setId)
    val scroll = rememberScrollState()
    var width by remember { mutableStateOf(0) }
    val at = pages.indexOfFirst { it.id == state.currentPageId }
    // the open one stays in sight, with a bit of the next beside it
    LaunchedEffect(at, width, scroll.maxValue) {
        if (pages.isNotEmpty() && width > 0) {
            val step = (scroll.maxValue + width) / pages.size
            scroll.animateScrollTo((step * at - (width - step) / 2).coerceIn(0, scroll.maxValue))
        }
    }
    Row(Modifier.fillMaxWidth().onSizeChanged { width = it.width }.horizontalScroll(scroll), horizontalArrangement = Arrangement.spacedBy(LP.gapS)) {
        for (p in pages) Thumb(graph, state, p, pages.size)
    }
}

@Composable
private fun Thumb(graph: AppGraph, state: SessionState, page: Page, of: Int) {
    val open = page.id == state.currentPageId
    val n = page.review!!.n
    val bmp by rememberBitmap(graph.images, graph.session.pictureUrl(state, page))
    val verdict = ReviewSets.verdict(state, page)
    val name = stringResource(R.string.review_picture_desc, n, of, page.title.orEmpty())
    val shape = RoundedCornerShape(LP.thumbCorner)
    Box(
        Modifier.size(THUMB_W, THUMB_H).clip(shape).background(LP.surface3)
            .border(if (open) 2.dp else 1.dp, if (open) LP.accent else LP.line, shape)
            .clickable(role = Role.Tab) { graph.session.selectPage(page.id) }
            .semantics { contentDescription = name; selected = open; role = Role.Tab },
    ) {
        bmp?.let { Image(it.asImageBitmap(), null, contentScale = ContentScale.Crop, modifier = Modifier.matchParentSize().padding(if (open) 2.dp else 1.dp).clip(shape)) }
        Badge(Modifier.align(Alignment.BottomStart)) { Text("$n", style = MaterialTheme.typography.labelSmall, color = LP.text) }
        if (verdict != null) Badge(Modifier.align(Alignment.BottomEnd)) {
            Icon(painterResource(if (verdict == Verdict.GOOD) LpIcons.check else R.drawable.ic_edit), null,
                tint = if (verdict == Verdict.GOOD) LP.ok else LP.accent, modifier = Modifier.size(14.dp))
        }
        if (page.review.ai?.state == "done") Box(Modifier.align(Alignment.TopEnd).padding(LP.gapXs)) { StatusDot(LP.ok) }
    }
}

@Composable
private fun Badge(modifier: Modifier, content: @Composable () -> Unit) {
    Box(modifier.padding(LP.gapXs).size(20.dp).clip(CircleShape).background(LP.surface), contentAlignment = Alignment.Center) { content() }
}

@Composable
private fun Answers(graph: AppGraph, state: SessionState, page: Page, stacked: Boolean) {
    val scope = rememberCoroutineScope()
    val now = ReviewSets.verdict(state, page)
    fun tap(v: Verdict) {
        // the same answer again takes it back
        val back = Verdict.of(page.review?.verdict) == v && now == v
        graph.session.setVerdict(page.id, v.takeIf { !back })
        if (back || v != Verdict.GOOD) return
        scope.launch {
            delay(NEXT_MS)
            val st = graph.session.state.value ?: return@launch
            // only if he has not moved on, or begun to draw or talk
            if (st.currentPageId == page.id && !graph.session.busy) ReviewSets.nextOpen(st, page.id)?.let { graph.session.selectPage(it) }
        }
    }
    @Composable fun answer(v: Verdict, text: Int, icon: Int, m: Modifier) {
        val on = now == v
        Box(m.semantics { selected = on }) {
            OutlineButton(stringResource(text), Modifier.fillMaxWidth().then(if (on) Modifier.clip(CircleShape).background(LP.accent.copy(alpha = LP.SELECTION_FILL_ALPHA)) else Modifier), accent = on, icon = icon) { tap(v) }
        }
    }
    if (stacked) {
        answer(Verdict.GOOD, R.string.review_good, LpIcons.check, Modifier.fillMaxWidth())
        answer(Verdict.CHANGE, R.string.review_change, R.drawable.ic_edit, Modifier.fillMaxWidth())
    } else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(LP.gapS)) {
        answer(Verdict.GOOD, R.string.review_good, LpIcons.check, Modifier.weight(1f))
        answer(Verdict.CHANGE, R.string.review_change, R.drawable.ic_edit, Modifier.weight(1f))
    }
}

/** Where the feedback is, then what the AI says. Both keep their place, so the page above never moves. */
@Composable
private fun Signs(state: SessionState, page: Page, connected: Boolean) {
    val sign = FeedbackSign.of(state, page, connected)
    val saved = page.review?.saved
    val context = LocalContext.current
    val text = when (sign) {
        FeedbackSign.NOTHING -> stringResource(R.string.review_nothing)
        FeedbackSign.WAITS -> stringResource(R.string.review_waits)
        FeedbackSign.COMING -> stringResource(R.string.review_coming)
        FeedbackSign.ARRIVED -> stringResource(R.string.review_arrived, DateFormat.getTimeFormat(context).format(Date(saved?.t ?: 0)))
    }
    Column(Modifier.heightIn(min = 62.dp).semantics { liveRegion = LiveRegionMode.Polite }, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (sign == FeedbackSign.ARRIVED) Icon(painterResource(LpIcons.check), null, tint = LP.ok, modifier = Modifier.size(16.dp))
            if (sign == FeedbackSign.WAITS) Icon(painterResource(LpIcons.offline), null, tint = LP.textDim, modifier = Modifier.size(16.dp))
            Text(text, style = MaterialTheme.typography.labelLarge, color = if (sign == FeedbackSign.ARRIVED) LP.text else LP.textDim)
        }
        page.review?.ai?.let { AiSays(it) }
    }
}

@Composable
private fun AiSays(ai: ReviewAi) {
    var all by remember(ai) { mutableStateOf(false) }
    val state = stringResource(when (ai.state) {
        "done" -> R.string.review_ai_done
        "working" -> R.string.review_ai_working
        else -> R.string.review_ai_seen
    })
    Text(
        if (ai.text.isBlank()) state else stringResource(R.string.review_ai_says, state, ai.text),
        style = MaterialTheme.typography.labelLarge, color = LP.text, maxLines = if (all) 12 else 2, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.fillMaxWidth().clickable { all = !all },
    )
}
