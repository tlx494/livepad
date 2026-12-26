package com.danielodea.livepad.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.MicRoute
import com.danielodea.livepad.core.SendRule
import com.danielodea.livepad.core.SlotView
import com.danielodea.livepad.core.StripSay
import com.danielodea.livepad.core.StripSlots
import com.danielodea.livepad.net.ConnState
import com.danielodea.livepad.protocol.Segment
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.ui.kit.EditField
import com.danielodea.livepad.ui.kit.LevelMeter
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.LpMenu
import com.danielodea.livepad.ui.kit.MenuItem
import com.danielodea.livepad.ui.kit.OutlineButton
import com.danielodea.livepad.ui.kit.Readout
import com.danielodea.livepad.ui.kit.SheetFrame
import com.danielodea.livepad.ui.kit.Tabular
import com.danielodea.livepad.ui.kit.TimecodeText
import com.danielodea.livepad.ui.local.LocalAtHome
import com.danielodea.livepad.ui.local.LocalPaired
import com.danielodea.livepad.ui.local.OptionsElsewhere
import com.danielodea.livepad.ui.local.OptionsNeedComputer
import com.danielodea.livepad.ui.theme.LP
import com.danielodea.livepad.ui.theme.Readouts

/** The options along the top of the page, for whom Settings put them there; the panel under the page holds the rest. */
@Composable
fun StripTop(graph: AppGraph, state: SessionState?) {
    Column(Modifier.fillMaxWidth().background(LP.surface)) {
        OptionsBody(graph, state, vertical = false, Modifier.fillMaxWidth())
        HorizontalDivider(color = LP.line)
    }
}

/**
 * Over the options: the switch for them, with its name, and Send while there is an AI session to send to
 * (core/SendRule.kt). [vertical]: in the narrow column beside the page, one under the other.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun OptionsHead(graph: AppGraph, state: SessionState?, vertical: Boolean) {
    val conn by graph.client.conn.collectAsState()
    val connected = conn == ConnState.CONNECTED
    val steered = steered(state)
    val send = state != null && SendRule.shown(LocalPaired.current && LocalAtHome.current, review = false, connected, state.agentConnected)
    if (!steered && !send) return
    FlowRow(Modifier.fillMaxWidth().padding(horizontal = if (vertical) LP.gapS else LP.gapL), horizontalArrangement = Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
        if (steered) Row(
            (if (vertical) Modifier.fillMaxWidth() else Modifier).heightIn(min = LP.target)
                .toggleable(state?.live == true, enabled = connected, role = Role.Switch) { graph.session.setLive(it) },
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = if (vertical) Arrangement.SpaceBetween else Arrangement.spacedBy(LP.gapM),
        ) {
            Text(stringResource(R.string.live), style = MaterialTheme.typography.labelLarge, color = if (connected) LP.text else LP.textDim, modifier = Modifier.weight(1f, fill = false))
            Switch(state?.live == true, null, enabled = connected, colors = lpSwitchColors())
        }
        if (send) {
            val desc = stringResource(R.string.send_desc)
            OutlineButton(stringResource(R.string.send), Modifier.semantics { contentDescription = desc }) { graph.session.sendForAnalysis() }
        }
    }
}

/**
 * The options, or the one line that says how to get them. Each slot keeps its last picture until the new one is
 * ready. Tap = under your drawing (tap again takes it out), a long press = its menu.
 */
@Composable
fun OptionsBody(graph: AppGraph, state: SessionState?, vertical: Boolean, modifier: Modifier) {
    val conn by graph.client.conn.collectAsState()
    val connected = conn == ConnState.CONNECTED
    // one height for the options and for every line in their place, so nothing moves when they come
    val place = if (vertical) modifier else modifier.heightIn(min = stripHeight())
    val edge = if (vertical) LP.gapS else LP.gapL
    if (!LocalPaired.current) return OptionsNeedComputer(graph, edge, place)
    if (!LocalAtHome.current) return OptionsElsewhere(graph, edge, place)
    val slots = state?.let { StripSlots.compute(it) }.orEmpty()
    val urls = slots.map { v -> if (v.image != null && state != null) graph.session.imageUrl(state, v.image) else null }
    val say = StripSay.of(state, connected, slots.isNotEmpty(), urls.any { it != null && (it.startsWith("file:") || graph.images.cached(it) != null) })
    Box(place, contentAlignment = if (vertical) Alignment.TopCenter else Alignment.TopStart) {
        if (say != StripSay.OPTIONS) Text(stringResource(say.words()), color = LP.textDim, style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.padding(horizontal = edge, vertical = LP.gapS))
        else Options(graph, state!!, slots, urls, connected, vertical)
    }
}

/** The sliders are there whenever options can come: at home on a computer that makes pictures. */
@Composable
fun steered(state: SessionState?): Boolean =
    state != null && LocalPaired.current && LocalAtHome.current && state.picturesAvailable != false

/** Sideways: two options beside each other. */
val sideOptionsWidth = LP.stripThumbSide * 2 + LP.gapS * 3

private fun StripSay.words(): Int = when (this) {
    StripSay.NO_GENERATOR -> R.string.options_no_generator
    StripSay.OFFLINE -> R.string.options_empty_offline
    StripSay.LIVE_OFF -> R.string.options_empty_live_off
    StripSay.WARMING -> R.string.options_empty_warming
    else -> R.string.options_empty
}

/** Upright, four places fill the width; the row is as high as one of them. */
@Composable
private fun thumbSide(): Dp {
    val wide = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp() }
    return ((wide - LP.gapL * 2 - LP.gapS * 3) / 4).coerceIn(48.dp, LP.stripThumbMax)
}

@Composable
private fun stripHeight(): Dp = thumbSide() + LP.gapS + LP.gapXs

@Composable
private fun Options(graph: AppGraph, state: SessionState, slots: List<SlotView>, urls: List<String?>, connected: Boolean, vertical: Boolean) {
    val gap = LP.gapS
    val picked = state.pages.firstOrNull { it.id == state.currentPageId }?.underlay?.optionId
    val side = if (vertical) LP.stripThumbSide else thumbSide()
    val item: @Composable (Int) -> Unit = { i ->
        val v = slots[i]
        OptionThumb(graph, urls[i], v, picked != null && picked == v.imageOptionId, connected, Modifier.size(side))
    }
    val more: @Composable () -> Unit = { OneMore(connected && StripSlots.canAddOne(state), Modifier.size(side)) { graph.session.oneMore() } }
    // one he asked for comes into view
    val pending = slots.lastOrNull()?.let { it.option.status == "pending" && it.option.slot > 0 } == true
    if (vertical) {
        LazyVerticalGrid(GridCells.Fixed(2), Modifier.padding(horizontal = gap), contentPadding = PaddingValues(bottom = gap), verticalArrangement = Arrangement.spacedBy(gap), horizontalArrangement = Arrangement.spacedBy(gap)) {
            items(slots.size, key = { slots[it].option.slot }) { item(it) }
            item(key = "more") { more() }
        }
    } else {
        val list = rememberLazyListState()
        LaunchedEffect(slots.size) { if (pending && slots.size > 3) list.animateScrollToItem(slots.size) else if (slots.size <= 3) list.scrollToItem(0) }
        LazyRow(Modifier.padding(top = LP.gapXs, bottom = gap), state = list, contentPadding = PaddingValues(horizontal = LP.gapL), horizontalArrangement = Arrangement.spacedBy(gap)) {
            items(slots.size, key = { slots[it].option.slot }) { item(it) }
            item(key = "more") { more() }
        }
    }
}

/** One option more, beside the ones that are there. */
@Composable
private fun OneMore(enabled: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val color = if (enabled) LP.textDim else LP.textDim.copy(alpha = 0.4f)
    Column(
        modifier.clip(RoundedCornerShape(LP.thumbCorner)).clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        verticalArrangement = Arrangement.spacedBy(LP.gapXs, Alignment.CenterVertically), horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // at large text the words do not fit the place: the plus alone, with its name for TalkBack
        val named = LocalDensity.current.fontScale <= 1.5f
        val name = stringResource(R.string.one_more)
        Icon(painterResource(LpIcons.add), name.takeUnless { named }, tint = color, modifier = Modifier.size(LP.icon))
        if (named) Text(name, color = color, style = MaterialTheme.typography.labelMedium, maxLines = 1)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun OptionThumb(graph: AppGraph, url: String?, v: SlotView, picked: Boolean, connected: Boolean, modifier: Modifier) {
    val shape = RoundedCornerShape(LP.thumbCorner)
    // asked for again when the computer is back
    val bmp by key(connected) { rememberBitmap(graph.images, url) }
    var menu by remember { mutableStateOf(false) }
    val label = stringResource(
        when {
            picked -> R.string.option_under_desc
            v.failed && v.image != null -> R.string.option_failed_desc
            else -> R.string.option_desc
        }, v.option.slot + 1,
    )
    val menuLabel = stringResource(R.string.gallery_menu_fmt, label)
    val target = v.imageOptionId
    // The tally: an amber ring with a surface gap; a hairline on the others.
    val ring = if (picked) Modifier.border(LP.tallyRing, LP.tally, shape).padding(LP.tallyRing + LP.tallyGap)
    else Modifier.border(1.dp, LP.line, shape).padding(1.dp)
    Box(
        modifier.clip(shape).then(ring).clip(RoundedCornerShape(LP.thumbCorner - 2.dp)).background(LP.desk)
            .combinedClickable(
                enabled = target != null,
                onClick = { target?.let { graph.session.tapOption(it) } },
                onLongClick = { menu = true },
                onClickLabel = label, onLongClickLabel = menuLabel,
            )
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        if (bmp != null) {
            Image(bmp!!.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
        } else if (v.option.status == "failed") {
            Text(stringResource(R.string.option_failed), color = LP.textDim, style = MaterialTheme.typography.labelMedium)
        } else if (connected) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = LP.textDim)
        } else {
            // nothing is on its way while the computer is gone
            Icon(painterResource(LpIcons.image), null, tint = LP.textDim, modifier = Modifier.size(20.dp))
        }
        if (bmp != null && v.updating && connected) {
            CircularProgressIndicator(Modifier.align(Alignment.TopEnd).padding(6.dp).size(14.dp), strokeWidth = 2.dp, color = LP.textDim)
        }
        if (bmp != null && v.failed) ThumbLabel(stringResource(R.string.option_failed), LP.warn, Modifier.align(Alignment.TopStart).padding(4.dp))
        // only on the one he chose, and in its corner: the middle of an option always picks
        if (picked && bmp != null) Box(
            Modifier.align(Alignment.BottomEnd).size(OPTION_MENU).clickable(role = Role.Button, onClickLabel = menuLabel) { menu = true }
                .semantics { contentDescription = menuLabel }.padding(4.dp),
            contentAlignment = Alignment.BottomEnd,
        ) {
            Box(Modifier.size(22.dp).clip(CircleShape).background(LP.surface.copy(alpha = 0.9f)).border(1.dp, LP.line, CircleShape), contentAlignment = Alignment.Center) {
                Icon(painterResource(LpIcons.more), null, tint = LP.text, modifier = Modifier.size(16.dp))
            }
        }
        if (menu && target != null) LpMenu(listOfNotNull(
            MenuItem(if (picked) LpIcons.close else LpIcons.layers, stringResource(if (picked) R.string.option_take_out else R.string.option_put_under)) { graph.session.tapOption(target) },
            MenuItem(LpIcons.refine, stringResource(R.string.refine)) { graph.session.refineOption(target) }.takeIf { connected },
        ), onDismiss = { menu = false })
    }
}

/** Under half of the smallest option, so the menu's corner never reaches its middle. */
private val OPTION_MENU = 34.dp

/** A small word on an option's picture. */
@Composable
private fun ThumbLabel(text: String, color: Color, modifier: Modifier = Modifier) {
    Text(
        text,
        color = color,
        style = MaterialTheme.typography.labelMedium,
        maxLines = 1,
        softWrap = false,
        modifier = modifier.clip(CircleShape).background(LP.surface.copy(alpha = 0.9f))
            .border(1.dp, LP.line, CircleShape).padding(horizontal = 6.dp, vertical = 3.dp),
    )
}

/** How long until pictures, in the lane: a level that runs down with the time left, counted down here once a second. */
@Composable
fun GpuReadout(graph: AppGraph, etaMs: Long?) {
    val readouts = LP.readouts
    val receivedAt = remember(etaMs) { graph.client.mono() }
    var now by remember { mutableLongStateOf(graph.client.mono()) }
    LaunchedEffect(etaMs) {
        while (true) {
            now = graph.client.mono()
            kotlinx.coroutines.delay(1000)
        }
    }
    val elapsed = now - receivedAt
    val left = Readout.secondsLeft(etaMs, elapsed)?.takeIf { it > 0 && readouts != Readouts.OFF }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(LP.gapS),
        modifier = Modifier.semantics(mergeDescendants = true) {}) {
        if (left != null) LevelMeter(Readout.warmFraction(etaMs, elapsed), LP.textDim, Modifier.width(40.dp))
        Text(if (left != null) stringResource(R.string.gpu_subtle_fmt, Readout.duration(left)) else stringResource(R.string.gpu_warming), color = LP.textDim,
            style = MaterialTheme.typography.labelLarge.merge(Tabular), maxLines = 1)
    }
}

/** Everything said and typed in this session, with timecode; tap a line to fix its words. */
@Composable
fun TranscriptSheet(graph: AppGraph, segments: List<Segment>, review: Boolean = false, onDismiss: () -> Unit) {
    var editing by remember { mutableStateOf<Segment?>(null) }
    val shown = segments.filter { it.text.isNotBlank() }
    val start = shown.filter { it.final }.minOfOrNull { it.t0 } ?: 0L
    val timecode = LP.readouts != Readouts.OFF
    SheetFrame(stringResource(R.string.transcript_title), onDismiss) {
        NoteField(graph)
        val mic by graph.session.mic.collectAsState()
        mic.by?.takeIf { mic.on }?.let { who ->
            Text(stringResource(if (who == MicRoute.PHONE) R.string.transcript_by_phone else R.string.transcript_by_computer), color = LP.textDim,
                style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(horizontal = LP.gapL, vertical = LP.gapXs))
        }
        if (shown.isEmpty()) {
            Text(stringResource(if (review) R.string.review_words_empty else R.string.transcript_empty), color = LP.textDim, style = MaterialTheme.typography.bodyLarge,
                modifier = Modifier.padding(LP.gapL))
        }
        // opens at the words just said, and follows them while he talks
        val list = rememberLazyListState(initialFirstVisibleItemIndex = (shown.size - 1).coerceAtLeast(0))
        LaunchedEffect(shown.size) {
            val atEnd = (list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) >= shown.size - 2
            if (atEnd && !list.isScrollInProgress) list.scrollToItem((shown.size - 1).coerceAtLeast(0))
        }
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 400.dp).padding(bottom = LP.gapM), state = list) {
            items(shown, key = { it.id }) { s ->
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = s.final) { editing = s }
                        .padding(horizontal = LP.gapL, vertical = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(LP.gapM),
                ) {
                    if (timecode) {
                        TimecodeText(if (s.final) s.t0 - start else 0, Modifier.width(40.dp).padding(top = 3.dp),
                            color = if (s.final) LP.textDim else LP.textDim.copy(alpha = 0f))
                    }
                    Text(s.text, color = if (s.final) LP.text else LP.textDim, style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.weight(1f))
                }
                HorizontalDivider(color = LP.line, modifier = Modifier.padding(start = LP.gapL))
            }
        }
    }
    editing?.let { seg ->
        var text by remember(seg.id) { mutableStateOf(seg.text) }
        AlertDialog(
            onDismissRequest = { editing = null },
            containerColor = LP.surface2,
            shape = RoundedCornerShape(LP.corner),
            title = { Text(stringResource(R.string.transcript_edit), style = MaterialTheme.typography.titleMedium) },
            text = { EditField(seg.text, replace = false) { text = it } },
            confirmButton = {
                TextButton(onClick = { graph.session.editTranscript(seg.id, text.trim()); editing = null }) {
                    Text(stringResource(R.string.save), color = LP.accent)
                }
            },
            dismissButton = { TextButton(onClick = { editing = null }) { Text(stringResource(R.string.cancel), color = LP.text) } },
        )
    }
}

/** Typed note: `t` is when he started typing, so it lines up with what he was drawing then. */
@Composable
private fun NoteField(graph: AppGraph) {
    var text by remember { mutableStateOf("") }
    var startedMono by remember { mutableStateOf<Long?>(null) }
    Row(Modifier.fillMaxWidth().padding(horizontal = LP.gapL, vertical = LP.gapXs), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(LP.gapS)) {
        OutlinedTextField(
            text,
            { v ->
                if (startedMono == null && v.isNotEmpty()) startedMono = graph.client.mono()
                if (v.isEmpty()) startedMono = null
                text = v
            },
            placeholder = { Text(stringResource(R.string.note_hint), color = LP.textDim) },
            singleLine = true,
            shape = RoundedCornerShape(LP.corner),
            modifier = Modifier.weight(1f),
        )
        OutlineButton(stringResource(R.string.note_add), enabled = text.isNotBlank()) {
            graph.session.addNote(text, startedMono ?: graph.client.mono())
            text = ""; startedMono = null
        }
    }
}
