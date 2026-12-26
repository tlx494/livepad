package com.danielodea.livepad.ui

import android.widget.Toast
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.ToolKind
import com.danielodea.livepad.core.ClaudeLabel
import com.danielodea.livepad.core.Cover
import com.danielodea.livepad.core.Edge
import com.danielodea.livepad.core.LayerList
import com.danielodea.livepad.core.MicHint
import com.danielodea.livepad.core.PauseRule
import com.danielodea.livepad.core.SheetAt
import com.danielodea.livepad.core.StripLayout
import com.danielodea.livepad.core.StripSlots
import com.danielodea.livepad.data.AppSettings
import com.danielodea.livepad.net.ConnState
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.ui.kit.LpChip
import com.danielodea.livepad.ui.kit.LpIconButton
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.OutlineButton
import com.danielodea.livepad.ui.kit.PillButton
import com.danielodea.livepad.ui.kit.Readout
import com.danielodea.livepad.ui.kit.StatusDot
import com.danielodea.livepad.ui.kit.Tone
import com.danielodea.livepad.ui.layers.LayersPopover
import com.danielodea.livepad.ui.local.AnchoredPopover
import com.danielodea.livepad.ui.local.ComputerControl
import com.danielodea.livepad.ui.local.LocalAtHome
import com.danielodea.livepad.ui.local.LocalPaired
import com.danielodea.livepad.ui.share.SyncIcon
import com.danielodea.livepad.ui.sheet.PageSheet
import com.danielodea.livepad.ui.sheet.SideSheet
import com.danielodea.livepad.ui.sheet.rememberPageSheet
import com.danielodea.livepad.ui.steer.SteerSliders
import com.danielodea.livepad.ui.steer.rememberSteerUi
import com.danielodea.livepad.ui.steer.shownSteer
import com.danielodea.livepad.ui.theme.Contrast
import com.danielodea.livepad.ui.theme.LP
import com.danielodea.livepad.core.ReviewSets
import com.danielodea.livepad.ui.review.ReviewBar
import com.danielodea.livepad.ui.review.reviewSet
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * The canvas screen in the Native look (`docs/design-native.md`): the top bar, the page, and the panel he drags
 * under it (sideways: beside it) with the tools, the options, the sliders and the row with the words and the mic.
 */
@Composable
fun CanvasScreen(graph: AppGraph, settings: AppSettings) {
    val session = graph.session
    val state by session.state.collectAsState()
    val context = LocalContext.current
    var showTranscript by remember { mutableStateOf(false) }
    var zoomed by remember { mutableStateOf(false) }
    val onZoomed: (Boolean) -> Unit = { zoomed = it }

    LaunchedEffect(Unit) {
        session.notices.collect { Toast.makeText(context, it, Toast.LENGTH_SHORT).show() }
    }
    LaunchedEffect(Unit) { session.closed.collect { graph.commands.closedThere(it) } }
    LaunchedEffect(Unit) { graph.syncer.moving.collect { graph.commands.movingOver(it) } }
    val homed by session.homed.collectAsState()

    CompositionLocalProvider(LocalPaired provides (settings.pairing != null), LocalAtHome provides homed) {
    val over by graph.actions.open.collectAsState()
    // behind a full screen there is nothing to read out, and nothing to draw again at every frame of its scrolling
    val hush = if (over?.fullScreen == true) Modifier.clearAndSetSemantics { }.drawWithContent { } else Modifier
    BoxWithConstraints(hush.fillMaxSize().background(LP.surface).safeDrawingPadding()) {
        val edge = StripLayout.edge(constraints.maxWidth, constraints.maxHeight, settings.strip)
        val landscape = edge.vertical
        val steerUi = rememberSteerUi()
        val set = reviewSet(state)
        // on a picture he was asked about, only what was said about it
        val words = state?.let { if (set != null) ReviewSets.words(it, it.currentPageId) else it.segments }.orEmpty()
        val steer = if (set == null && steered(state)) state?.let { shownSteer(it, steerUi) } else null
        val sheet = rememberPageSheet(if (landscape) settings.sheetSide else settings.sheet, landscape) { at -> graph.scope.launch { graph.settings.setSheet(at, landscape) } }
        // what the panel holds comes in with the design: until then it takes its place without a movement
        LaunchedEffect(sheet, state != null) { if (state != null) { delay(SETTLE_IN_MS); sheet.settled = true } }
        val sliders: (@Composable ColumnScope.() -> Unit)? = steer?.let { s -> { SteerSliders(graph, s, steerUi) } }
        // a new page is made for the options' place, or for the row alone; never for the sliders, which come and go
        val rest = (if (sheet.at == SheetAt.LOW) sheet.stops.low else sheet.stops.middle).roundToInt()
        Column(Modifier.fillMaxSize()) {
            TopBar(graph, state, settings, laneInBar = landscape, zoomed = zoomed)
            HorizontalDivider(color = LP.line)
            if (landscape) {
                val right = edge == Edge.RIGHT
                fun cover(px: Int) = if (right) Cover(right = px) else Cover(left = px)
                BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().clipToBounds()) {
                    CanvasArea(graph, state, settings, onZoomed, { cover(sheet.size.roundToInt()) }, cover(rest), Modifier.fillMaxSize().background(LP.desk))
                    SideSheet(graph, sheet, constraints.maxWidth, right, if (set != null) REVIEW_SIDE else sideOptionsWidth, Modifier.align(if (right) Alignment.CenterEnd else Alignment.CenterStart),
                        options = {
                            if (set != null) ReviewBar(graph, state!!, set, vertical = true)
                            else Column(Modifier.fillMaxHeight()) {
                                OptionsHead(graph, state, vertical = true)
                                OptionsBody(graph, state, vertical = true, Modifier.weight(1f).fillMaxWidth())
                            }
                        }, sliders = sliders)
                }
                HorizontalDivider(color = LP.line)
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = LP.gapL, vertical = LP.gapXs),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(LP.gapS),
                ) {
                    // the words get all the room the tools and the mic leave
                    TranscriptLine(words, set != null, Modifier.weight(1f).height(LP.micSize)) { showTranscript = true }
                    Tools(graph, Modifier)
                    ScribbleMark(graph)
                    MicButton(graph)
                }
            } else {
                if (edge == Edge.TOP && set == null) AnimatedVisibility(sheet.at != SheetAt.LOW) { StripTop(graph, state) }
                BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().clipToBounds()) {
                    CanvasArea(graph, state, settings, onZoomed, { Cover(bottom = sheet.size.roundToInt()) }, Cover(bottom = rest), Modifier.fillMaxSize().background(LP.desk))
                    PageSheet(graph, sheet, constraints.maxHeight, Modifier.align(Alignment.BottomCenter),
                        options = {
                            Tools(graph, Modifier.fillMaxWidth().padding(horizontal = LP.gapXs))
                            if (set != null) ReviewBar(graph, state!!, set, vertical = false)
                            else {
                                OptionsHead(graph, state, vertical = false)
                                if (edge == Edge.BOTTOM) OptionsBody(graph, state, vertical = false, Modifier.fillMaxWidth())
                            }
                        }, sliders = sliders) {
                        SpeechRow(graph, words, set != null, { showTranscript = true }) { Lane(graph, state, settings, zoomed, it) }
                    }
                }
            }
        }
    }

    val said = state?.let { if (reviewSet(it) != null) ReviewSets.words(it, it.currentPageId) else it.segments }.orEmpty()
    if (showTranscript) TranscriptSheet(graph, said, reviewSet(state) != null) { showTranscript = false }
    FeatureHost(graph, settings)
    }
}

/** Which design this is and what it has cost, back and forth, and the menu. What works on the page is under it. */
@Composable
private fun TopBar(graph: AppGraph, state: SessionState?, settings: AppSettings, laneInBar: Boolean, zoomed: Boolean) {
    val session = graph.session
    val undoRedo by session.undoRedo.collectAsState()
    Row(
        Modifier.fillMaxWidth().height((if (laneInBar) LP.topBarHeight else CANVAS_BAR) * LocalDensity.current.fontScale.coerceIn(1f, 1.4f)).padding(horizontal = LP.gapXs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        LpIconButton(LpIcons.gallery, stringResource(R.string.title_open_gallery)) { graph.actions.openGallery() }
        // a picture he was asked about costs nothing
        val spent = state?.budget?.takeIf { settings.pairing != null && reviewSet(state) == null }?.let { stringResource(R.string.spent_fmt, Readout.aud(it.sessionAud)) }
        if (laneInBar) {
            if (state != null) { DesignTitle(graph, state, Modifier.widthIn(max = 260.dp), spent); PageCount(graph, state) }
            Lane(graph, state, settings, zoomed, Modifier.weight(1f).height(LP.topBarHeight).padding(horizontal = LP.gapXs))
        } else Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            if (state != null) { DesignTitle(graph, state, Modifier.weight(1f, fill = false), spent); PageCount(graph, state) }
        }
        if (settings.pairing != null) SyncIcon(graph) { }
        LpIconButton(LpIcons.undo, stringResource(R.string.undo), enabled = undoRedo.first) { graph.hand.put(); session.undo() }
        LpIconButton(LpIcons.redo, stringResource(R.string.redo), enabled = undoRedo.second) { session.redo() }
        FeatureMenu(graph)
    }
}

/** Two lines: the name and the spend. */
private val CANVAS_BAR = 56.dp
/** ui/review/ReviewBar.kt, sideways. */
private val REVIEW_SIDE = 232.dp
private const val SETTLE_IN_MS = 600L

@Composable
fun lpSwitchColors() = SwitchDefaults.colors(
    checkedThumbColor = LP.onAccent,
    checkedTrackColor = LP.accent,
    checkedBorderColor = LP.accent,
    uncheckedThumbColor = LP.textDim,
    uncheckedTrackColor = LP.surface3,
    uncheckedBorderColor = LP.textDim,
)

/** Ticks the session clock once a second so "not answered in 20 s" can appear 20 s after a send. */
@Composable
private fun claudeLabel(graph: AppGraph, state: SessionState?): ClaudeLabel {
    var now by remember { mutableStateOf(graph.client.sessionTime(graph.client.mono())) }
    LaunchedEffect(state?.claude) {
        while (true) {
            now = graph.client.sessionTime(graph.client.mono())
            delay(1000)
        }
    }
    return ClaudeLabel.of(state?.claude, now)
}

/**
 * The lane: one reserved row for everything the app has to say (the AI's line, the paused state, a page
 * from the AI, pages on their way to the computer, the tally chip, Clear old ink, Fit, the mic hint). It sits in a place of fixed height (the speech row
 * in portrait, the top bar in landscape), so nothing it shows covers the page or moves it.
 */
@Composable
private fun Lane(graph: AppGraph, state: SessionState?, settings: AppSettings, zoomed: Boolean, modifier: Modifier) {
    val session = graph.session
    val pendingRef by session.pendingRef.collectAsState()
    val mic by session.mic.collectAsState()
    val said by graph.sayer.said.collectAsState()
    val conn by graph.client.conn.collectAsState()
    val label = claudeLabel(graph, state)
    val page = state?.pages?.firstOrNull { it.id == state.currentPageId }
    val picked = page?.underlay?.optionId
    val pickedShown = picked != null && state != null && StripSlots.compute(state).any { it.imageOptionId == picked }
    val budget = state?.budget
    val optionsFailed = state != null && state.live && budget?.paused != true && conn == ConnState.CONNECTED && StripSlots.roundFailed(state)
    val offline = com.danielodea.livepad.ui.share.rememberOfflineLine(graph, settings.pairing != null)?.takeIf { it.urgent }

    // what the AI says comes before the cap; that it says nothing comes after it
    val apart by graph.client.apart.collectAsState()
    val aiLine = label.kind != ClaudeLabel.Kind.NONE && !apart
    val aiFresh = aiLine && label.kind != ClaudeLabel.Kind.NOT_LISTENING && label.kind != ClaudeLabel.Kind.DONE

    val scroll = rememberScrollState()
    BoxWithConstraints(modifier, contentAlignment = Alignment.CenterStart) {
        val lane = maxWidth
        Row(
            Modifier.fillMaxWidth().fadeEdges(scroll).horizontalScroll(scroll),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(LP.gapS),
        ) {
            // round 7: pictures that came while he was drawing
            val waiting by graph.review.waiting.collectAsState()
            LaneItem(waiting != null) {
                val n = waiting?.count ?: 1
                LpChip(pluralStringResource(R.plurals.review_come, n, n), tone = Tone.ACCENT, icon = LpIcons.image) { graph.review.openWaiting() }
            }
            // what he just did, and the way back from it
            LaneItem(said != null) {
                val line = said ?: return@LaneItem
                ActionLine(lane, line.text, warn = false) {
                    if (line.action != null) OutlineButton(line.action, accent = true) { line.run?.invoke() }
                }
            }
            LaneItem(offline != null) {
                val line = offline ?: return@LaneItem
                ActionLine(lane, line.text, warn = true) {
                    when (line.action) {
                        com.danielodea.livepad.ui.share.OfflineLine.Action.RETRY ->
                            LpIconButton(LpIcons.refresh, stringResource(R.string.feat_retry), tint = LP.accent) { graph.client.retryNow() }
                        com.danielodea.livepad.ui.share.OfflineLine.Action.PAIR_AGAIN ->
                            OutlineButton(stringResource(R.string.offline_pair), accent = true) { graph.actions.openPairing() }
                        null -> Unit
                    }
                }
            }
            LaneItem(aiFresh) { AiLine(label) }
            val pause = PauseRule.of(budget)
            LaneItem(pause != PauseRule.NONE) {
                if (pause == PauseRule.DAY) {
                    ActionLine(lane, stringResource(R.string.budget_paused_day_fmt, com.danielodea.livepad.ui.kit.Readout.aud(budget?.capDayAud ?: 0.0)), warn = true) {
                        OutlineButton(stringResource(R.string.budget_change)) { graph.actions.openSettings() }
                    }
                } else {
                    ActionLine(lane, stringResource(R.string.budget_paused_session_fmt, com.danielodea.livepad.ui.kit.Readout.aud(budget?.capSessionAud ?: 0.0)), warn = true) {
                        OutlineButton(stringResource(R.string.budget_add)) { session.extendBudget(2.0) }
                    }
                }
            }
            // the strip says it itself while it has no options to show
            LaneItem(state?.gpu == "warming" && StripSlots.compute(state).isNotEmpty()) { GpuReadout(graph, state?.gpuEtaMs) }
            LaneItem(pause == PauseRule.NONE && budget != null && Readout.spendTone(budget.sessionAud, budget.capSessionAud, false) != Readout.Tone.NORMAL) {
                StatusLine(stringResource(R.string.spend_near_fmt, Readout.aud(budget?.sessionAud ?: 0.0), Readout.aud(budget?.capSessionAud ?: 0.0)), warn = true)
            }
            LaneItem(optionsFailed) {
                StatusLine(stringResource(if (state != null && StripSlots.refineFailed(state)) R.string.refine_failed else R.string.options_failed), warn = true, maxWidth = 236.dp)
            }
            // before the AI's stale line, which would push it off the screen
            val oldInk = state?.let { LayerList.oldInk(it, it.currentPageId) }
            LaneItem(oldInk != null) {
                LpChip(stringResource(if (oldInk?.on == true) R.string.show_old_ink else R.string.clear_old_ink)) { session.switchOldInk() }
            }
            LaneItem(aiLine && !aiFresh) { AiLine(label) }
            LaneItem(pendingRef != null) {
                LpChip(stringResource(R.string.ref_chip), tone = Tone.ACCENT) { session.openPendingRef() }
            }
            LaneItem(picked != null && !pickedShown) {
                LpChip(stringResource(R.string.under_drawing), tone = Tone.TALLY, closeLabel = stringResource(R.string.under_drawing_clear),
                    onClose = { session.clearUnderlay() })
            }
            LaneItem(mic.on && mic.hint == MicHint.BLOCKED) {
                LpChip(stringResource(R.string.mic_blocked), tone = Tone.WARN)
            }
            LaneItem(zoomed) {
                LpChip(stringResource(R.string.fit_view), icon = LpIcons.fit) { graph.canvasView?.resetView() }
            }
        }
    }
}

/** A line and what to press for it, never wider than the lane: the words wrap, so the button is not under the mic. */
@Composable
private fun ActionLine(lane: Dp, text: String, warn: Boolean, action: @Composable () -> Unit) {
    Row(Modifier.widthIn(max = lane), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(LP.gapS)) {
        Box(Modifier.weight(1f, fill = false)) { StatusLine(text, warn, maxWidth = 480.dp) }
        action()
    }
}

/** Where a Send has got to, or the AI's words. */
@Composable
private fun AiLine(label: ClaudeLabel) {
    val text = when (label.kind) {
        ClaudeLabel.Kind.SENT -> stringResource(R.string.ai_sent)
        ClaudeLabel.Kind.RECEIVED -> stringResource(R.string.ai_received)
        ClaudeLabel.Kind.DONE -> stringResource(R.string.ai_done)
        ClaudeLabel.Kind.NOT_LISTENING -> stringResource(R.string.ai_not_listening)
        ClaudeLabel.Kind.REPLY -> stringResource(R.string.ai_reply_fmt, label.text.orEmpty())
        ClaudeLabel.Kind.NONE -> ""
    }
    if (label.kind != ClaudeLabel.Kind.REPLY) return StatusLine(text, warn = label.kind == ClaudeLabel.Kind.NOT_LISTENING)
    // the lane holds two lines of it; a tap shows the rest
    var open by remember(text) { mutableStateOf(false) }
    val read = stringResource(R.string.ai_reply_open)
    Box(Modifier.clickable(role = Role.Button, onClickLabel = read) { open = true }) {
        StatusLine(text, warn = false)
        if (open) AnchoredPopover(onDismiss = { open = false }) {
            Text(label.text.orEmpty(), style = MaterialTheme.typography.bodyLarge,
                modifier = Modifier.widthIn(max = 340.dp).heightIn(max = 360.dp).verticalScroll(rememberScrollState()).padding(LP.gapL))
        }
    }
}

/** A lane entry fades in with a 4 dp rise (design-native.md, Motion). */
@Composable
private fun RowScope.LaneItem(visible: Boolean, content: @Composable () -> Unit) {
    AnimatedVisibility(
        visible,
        enter = fadeIn(tween(LP.POP_MS, easing = LP.ease)) + slideInVertically(tween(LP.POP_MS, easing = LP.ease)) { it / 8 },
        exit = fadeOut(tween(LP.POP_MS, easing = LP.ease)),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(LP.gapS)) { content() }
    }
}

@Composable
private fun StatusLine(text: String, warn: Boolean, maxWidth: Dp = 286.dp) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        StatusDot(if (warn) LP.warn else LP.accent, 6.dp)
        Text(text, color = if (warn) LP.warn else LP.text, style = MaterialTheme.typography.labelLarge.copy(lineHeight = 18.sp),
            maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = maxWidth))
    }
}

/** Pen, highlighter, eraser, Examine; the style button, Insert and Layers. Even spaces over the width it gets. */
@Composable
private fun Tools(graph: AppGraph, modifier: Modifier) {
    val session = graph.session
    val picked by session.tools.collectAsState()
    val tools = picked.usable(LocalPaired.current)
    var styleOpen by remember { mutableStateOf(false) }
    var settingsOf by remember { mutableStateOf<ToolKind?>(null) }
    var layersOpen by remember { mutableStateOf(false) }
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
        for ((kind, icon, label) in listOf(
            Triple(ToolKind.PEN, LpIcons.pen, R.string.tool_pen),
            Triple(ToolKind.HIGHLIGHTER, LpIcons.highlighter, R.string.tool_highlighter),
            Triple(ToolKind.ERASER, LpIcons.eraser, R.string.tool_eraser),
        )) Box(Modifier.weight(1f, fill = false)) {
            PillButton(icon, stringResource(label), selected = tools.tool == kind) { if (tools.tool == kind) settingsOf = kind else session.setTool(kind) }
            if (settingsOf == kind) AnchoredPopover(onDismiss = { settingsOf = null }) { if (kind == ToolKind.ERASER) EraserPopover(graph) { settingsOf = null } else StylePopover(graph) }
        }
        ComputerControl(graph, R.string.need_examine, Modifier.weight(1f, fill = false)) { dim, act ->
            Box(dim) {
                PillButton(LpIcons.examine, stringResource(R.string.tool_examine), selected = tools.tool == ToolKind.EXAMINE) { act { session.setTool(ToolKind.EXAMINE) } }
            }
        }
        Box(Modifier.weight(1f, fill = false)) {
            StyleButton(tools.inkColor(LP.penColors, LP.HIGHLIGHTER_COLOR), LP.target) { styleOpen = !styleOpen }
            if (styleOpen) AnchoredPopover(onDismiss = { styleOpen = false }) { StylePopover(graph) }
        }
        Box(Modifier.weight(1f, fill = false)) { PillButton(LpIcons.addPicture, stringResource(R.string.insert_picture)) { graph.actions.show(Feature.INSERT) } }
        Box(Modifier.weight(1f, fill = false)) {
            PillButton(LpIcons.layers, stringResource(R.string.layers), selected = layersOpen) { graph.hand.put(); layersOpen = !layersOpen }
            if (layersOpen) LayersPopover(graph) { layersOpen = false }
        }
    }
}

/** A dot in the current colour. */
@Composable
private fun StyleButton(hex: String, size: androidx.compose.ui.unit.Dp, onClick: () -> Unit) {
    val label = stringResource(R.string.style_desc)
    val c = androidx.compose.ui.graphics.Color(android.graphics.Color.parseColor(hex))
    Box(
        Modifier.height(LP.target).width(size).clip(CircleShape).clickable(role = Role.Button, onClickLabel = label) { onClick() }
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        InkDot(c, LP.surface, Modifier.size(22.dp))
    }
}

/** An ink as a dot on [panel], with a ring where the two are close (Contrast.edge). */
@Composable
private fun InkDot(ink: androidx.compose.ui.graphics.Color, panel: androidx.compose.ui.graphics.Color, modifier: Modifier) {
    val edge = Contrast.edge(ink, panel, LP.textDim, LP.line)
    Box(modifier.clip(CircleShape).background(ink).border(if (edge == LP.textDim) 1.5.dp else 1.dp, edge, CircleShape))
}

/** The eraser has one size; what it can do besides is the whole page. Undo brings it back. */
@Composable
private fun EraserPopover(graph: AppGraph, onDone: () -> Unit) {
    OutlineButton(stringResource(R.string.feat_clear_page), Modifier.padding(LP.gapM)) { onDone(); graph.session.clearPage() }
}

/** Six ink swatches (not for the highlighter, which is always yellow), then width as a slider. */
@Composable
private fun StylePopover(graph: AppGraph) {
    val session = graph.session
    val tools by session.tools.collectAsState()
    val widthDesc = stringResource(R.string.width_label)
    Column(Modifier.padding(LP.gapM).widthIn(max = 320.dp), verticalArrangement = Arrangement.spacedBy(LP.gapS)) {
        if (tools.tool != ToolKind.HIGHLIGHTER) Row(horizontalArrangement = Arrangement.spacedBy(LP.gapXs)) {
            LP.penColors.forEachIndexed { i, hex ->
                val c = androidx.compose.ui.graphics.Color(android.graphics.Color.parseColor(hex))
                val desc = stringResource(R.string.colour_fmt, i + 1)
                val chosen = tools.colorIndex == i
                Box(
                    Modifier.size(LP.target).clip(CircleShape).clickable(role = Role.Button, onClickLabel = desc) { session.setColor(i) }
                        .semantics { contentDescription = desc; selected = chosen },
                    contentAlignment = Alignment.Center,
                ) {
                    InkDot(c, LP.surface2, Modifier.size(36.dp).clip(CircleShape)
                        .border(if (chosen) 2.dp else 0.dp, if (chosen) LP.accent else LP.surface2, CircleShape).padding(4.dp))
                }
            }
        }
        Text(stringResource(R.string.width_label), color = LP.textDim, style = MaterialTheme.typography.labelMedium,
            modifier = Modifier.padding(horizontal = LP.gapS))
        com.danielodea.livepad.ui.kit.LpSlider(
            value = tools.widthIndex,
            onValueChange = { session.setWidth(it) },
            label = widthDesc,
            valueRange = 0f..LP.penWidths.lastIndex.toFloat(),
            modifier = Modifier.padding(horizontal = LP.gapS),
        )
    }
}

@Composable
fun lpSliderColors() = SliderDefaults.colors(
    thumbColor = LP.accent,
    activeTrackColor = LP.accent,
    inactiveTrackColor = LP.surface3,
    activeTickColor = LP.onAccent,
    inactiveTickColor = LP.textDim,
)

/**
 * A chip in the Native look; the round-1 name, kept because builder C's menu uses it. "⋯" draws the outlined
 * more icon. [selected] and [filled] tint the text and the line in the accent; never a filled slab.
 */
@Composable
fun ToolChip(label: String, selected: Boolean, enabled: Boolean = true, filled: Boolean = false, onClick: () -> Unit) {
    if (label == "⋯") {
        com.danielodea.livepad.ui.kit.LpIconButton(LpIcons.more, stringResource(R.string.feat_more), enabled = enabled, onClick = onClick)
        return
    }
    val accent = selected || filled
    val fg = when {
        !enabled -> LP.textDim.copy(alpha = 0.5f)
        accent -> LP.accent
        else -> LP.text
    }
    val press = remember { MutableInteractionSource() }
    Box(Modifier.heightIn(min = LP.target).clickable(press, null, enabled = enabled, role = Role.Button) { onClick() }
        .semantics { this.selected = selected }, contentAlignment = Alignment.Center) {
        Box(
            Modifier.heightIn(min = LP.toolHeight).clip(CircleShape).background(if (selected) LP.surface3 else LP.surface)
                .border(1.dp, if (accent) LP.accent else LP.line, CircleShape)
                .indication(press, ripple())
                .padding(horizontal = LP.gapM),
            contentAlignment = Alignment.Center,
        ) { Text(label, color = fg, style = MaterialTheme.typography.labelLarge, maxLines = 1) }
    }
}

/** Fades the lane's ends where more chips are scrolled out of view, so a cut chip reads as "scroll for more". */
private fun Modifier.fadeEdges(scroll: androidx.compose.foundation.ScrollState): Modifier =
    this.graphicsLayer { compositingStrategy = androidx.compose.ui.graphics.CompositingStrategy.Offscreen }
        .drawWithContent {
            drawContent()
            val w = 24.dp.toPx().coerceAtMost(size.width / 4)
            if (scroll.value > 0) drawRect(
                androidx.compose.ui.graphics.Brush.horizontalGradient(listOf(Color.Transparent, Color.Black), 0f, w),
                size = androidx.compose.ui.geometry.Size(w, size.height),
                blendMode = androidx.compose.ui.graphics.BlendMode.DstIn,
            )
            if (scroll.value < scroll.maxValue) drawRect(
                androidx.compose.ui.graphics.Brush.horizontalGradient(listOf(Color.Black, Color.Transparent), size.width - w, size.width),
                topLeft = androidx.compose.ui.geometry.Offset(size.width - w, 0f),
                size = androidx.compose.ui.geometry.Size(w, size.height),
                blendMode = androidx.compose.ui.graphics.BlendMode.DstIn,
            )
        }
