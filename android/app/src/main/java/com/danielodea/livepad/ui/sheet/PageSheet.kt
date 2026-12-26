package com.danielodea.livepad.ui.sheet

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.SheetAt
import com.danielodea.livepad.core.SheetRule
import com.danielodea.livepad.core.SheetStops
import com.danielodea.livepad.ui.theme.LP
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/*
 * Round 8 (U): the panel under the page, and beside it when the phone lies on its side. It has three places
 * (core/SheetRule.kt): only its row, the options, the options and the sliders. The page is fitted into what it
 * leaves (ui/InkCanvasView.kt, `covered`), so the whole page stays in view at every place.
 */

/** Where the panel is and how large it is now, in px. [size] is read while laying out and drawing only. */
@Stable
class PageSheetState(private val scope: CoroutineScope, first: SheetAt, private val save: (SheetAt) -> Unit) {
    var at by mutableStateOf(first)
        private set
    var stops by mutableStateOf(SheetStops(0f, 0f, 0f))
        private set
    var size by mutableFloatStateOf(0f)
        private set
    /** Under his finger. */
    var held = false
        private set
    /** Before the design is on screen what the panel holds still changes: it takes its place without a movement. */
    var settled = false
    private var run: Job? = null

    fun fit(s: SheetStops) {
        if (s == stops) return
        stops = s
        if (held) size = s.clamp(size)
        else if (settled) go(at)
        else size = s.of(at)
    }

    /** Larger by [by] px, as far as it goes. What it took. */
    fun drag(by: Float): Float {
        run?.cancel()
        held = true
        val to = stops.clamp(size + by)
        return (to - size).also { size = to }
    }

    /** Let go at [velocity] px/s, positive = growing. */
    fun letGo(velocity: Float) {
        if (!held) return
        held = false
        move(SheetRule.settle(stops, size, velocity))
    }

    fun move(to: SheetAt) {
        if (to != at) { at = to; save(to) }
        go(to)
    }

    private fun go(to: SheetAt) {
        run?.cancel()
        run = scope.launch { animate(size, stops.of(to), animationSpec = tween(LP.SETTLE_MS, easing = LP.settle)) { v, _ -> size = v } }
    }
}

@Composable
fun rememberPageSheet(first: SheetAt, side: Boolean, save: (SheetAt) -> Unit): PageSheetState {
    val scope = rememberCoroutineScope()
    return remember(side) { PageSheetState(scope, first, save) }
}

/**
 * Nothing on the panel takes a finger while the pen draws or has just left the page: a hand resting on it neither
 * moves it nor presses anything.
 */
private fun Modifier.notWhileDrawing(graph: AppGraph): Modifier = pointerInput(graph) {
    awaitEachGesture {
        val first = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val pen = first.type == PointerType.Stylus || first.type == PointerType.Eraser
        val s = graph.session
        var mine = SheetRule.takes(s.penDown, s.lastStrokeEndMono?.let { graph.client.mono() - it }, pen)
        if (!mine) first.consume()
        do {
            val e = awaitPointerEvent(PointerEventPass.Initial)
            if (s.penDown) mine = false
            if (!mine) e.changes.forEach { it.consume() }
        } while (e.changes.any { it.pressed })
    }
}

/** The bar he pulls; a tap goes one place on. For TalkBack it says where the panel is and moves it. */
@Composable
private fun Handle(sheet: PageSheetState, upright: Boolean) {
    val name = stringResource(R.string.sheet_name)
    val where = stringResource(when (sheet.at) {
        SheetAt.LOW -> R.string.sheet_low
        SheetAt.MIDDLE -> R.string.sheet_middle
        SheetAt.HIGH -> R.string.sheet_high
    })
    val more = stringResource(R.string.sheet_more)
    val less = stringResource(R.string.sheet_less)
    val place = if (upright) Modifier.fillMaxWidth().height(LP.handleHeight) else Modifier.fillMaxHeight().width(LP.handleHeight)
    Box(
        place.clickable(remember { MutableInteractionSource() }, null) { sheet.move(SheetRule.next(sheet.stops, sheet.at)) }
            .clearAndSetSemantics {
                contentDescription = name
                stateDescription = where
                role = Role.Button
                onClick(null) { sheet.move(SheetRule.next(sheet.stops, sheet.at)); true }
                customActions = listOfNotNull(
                    SheetRule.up(sheet.stops, sheet.at)?.let { to -> CustomAccessibilityAction(more) { sheet.move(to); true } },
                    SheetRule.down(sheet.stops, sheet.at)?.let { to -> CustomAccessibilityAction(less) { sheet.move(to); true } },
                )
            },
        contentAlignment = Alignment.Center,
    ) { Box((if (upright) Modifier.size(32.dp, 4.dp) else Modifier.size(4.dp, 32.dp)).clip(CircleShape).background(LP.textDim.copy(alpha = 0.5f))) }
}

/** Its edge towards the page: a shadow in light, in dark a hairline on the page's side only, open where the panel meets the screen's edge. */
@Composable
private fun Modifier.framed(shape: Shape, upright: Boolean, right: Boolean = true): Modifier {
    val base = (if (LP.isDark) this else shadow(8.dp, shape, ambientColor = LP.shadow, spotColor = LP.shadow)).clip(shape).background(LP.surface)
    if (!LP.isDark) return base
    val line = LP.line
    return base.drawWithContent {
        drawContent()
        val w = 1.dp.toPx()
        val r = CornerRadius(LP.sheetCorner.toPx())
        val past = r.x * 2
        // the far sides lie outside the clip
        val at = if (upright) Offset(-w, w / 2) else Offset(if (right) w / 2 else -past, -w)
        val whole = if (upright) Size(size.width + w * 2, size.height + past) else Size(size.width + past - w / 2, size.height + w * 2)
        drawRoundRect(line, at, whole, r, Stroke(w))
    }
}

/** What is out of sight is not read out either. */
private fun Modifier.hushed(yes: Boolean) = if (yes) clearAndSetSemantics { } else this

/**
 * Upright. [options] is what the middle place shows, [sliders] what the top one adds, [row] what always stays.
 * [room]: the page and the panel together, px.
 */
@Composable
fun PageSheet(
    graph: AppGraph, sheet: PageSheetState, room: Int, modifier: Modifier = Modifier,
    options: @Composable ColumnScope.() -> Unit, sliders: (@Composable ColumnScope.() -> Unit)?, row: @Composable () -> Unit,
) {
    val density = LocalDensity.current
    var optionsH by remember { mutableIntStateOf(with(density) { OPTIONS_GUESS.roundToPx() }) }
    var slidersH by remember { mutableIntStateOf(0) }
    var rowH by remember { mutableIntStateOf(with(density) { LP.speechRowHeight.roundToPx() }) }
    val handle = with(density) { LP.handleHeight.toPx() }
    val low = handle + rowH
    val stops = SheetRule.stops(room.toFloat(), low, low + optionsH, low + optionsH + if (sliders != null) slidersH else 0, with(density) { MIN_PAGE.toPx() })
    SideEffect { sheet.fit(stops) }

    val scroll = rememberScrollState()
    LaunchedEffect(sheet.at) { if (sheet.at != SheetAt.HIGH) scroll.animateScrollTo(0) }
    // the content scrolls only once the panel is as high as it goes; before that the pull is the panel's
    val pull = remember(sheet) { object : NestedScrollConnection {
        override fun onPreScroll(available: Offset, source: NestedScrollSource) =
            if (source == NestedScrollSource.UserInput && available.y < 0) Offset(0f, -sheet.drag(-available.y)) else Offset.Zero
        override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource) =
            if (source == NestedScrollSource.UserInput && available.y > 0) Offset(0f, -sheet.drag(-available.y)) else Offset.Zero
        override suspend fun onPreFling(available: Velocity): Velocity {
            if (!sheet.held) return Velocity.Zero
            val full = sheet.size >= sheet.stops.high && available.y < 0
            sheet.letGo(-available.y)
            return if (full) Velocity.Zero else available
        }
    } }
    val drag = Modifier.draggable(rememberDraggableState { sheet.drag(-it) }, Orientation.Vertical, onDragStopped = { sheet.letGo(-it) })
    val shape = RoundedCornerShape(topStart = LP.sheetCorner, topEnd = LP.sheetCorner)
    Column(
        modifier.fillMaxWidth()
            .layout { m, c ->
                val h = sheet.size.roundToInt().coerceIn(0, c.maxHeight)
                m.measure(c.copy(minHeight = h, maxHeight = h)).let { layout(it.width, h) { it.place(0, 0) } }
            }
            .framed(shape, upright = true).notWhileDrawing(graph),
    ) {
        Box(drag) { Handle(sheet, upright = true) }
        Column(Modifier.weight(1f).clipToBounds().hushed(sheet.at == SheetAt.LOW).nestedScroll(pull).verticalScroll(scroll)) {
            Column(Modifier.fillMaxWidth().onSizeChanged { optionsH = it.height }, content = options)
            if (sliders != null) Column(Modifier.fillMaxWidth().hushed(sheet.at != SheetAt.HIGH).onSizeChanged { slidersH = it.height }, content = sliders)
        }
        Column(drag.fillMaxWidth().onSizeChanged { rowH = it.height }) {
            HorizontalDivider(color = if (scroll.canScrollForward && sheet.at == SheetAt.HIGH) LP.line else LP.surface)
            row()
        }
    }
}

/**
 * Sideways, on the page's [right] or left: the handle, the options in [optionsWidth], and the sliders. The row
 * with the words, the tools and the mic is under the page and stays.
 */
@Composable
fun SideSheet(
    graph: AppGraph, sheet: PageSheetState, room: Int, right: Boolean, optionsWidth: Dp, modifier: Modifier = Modifier,
    options: @Composable () -> Unit, sliders: (@Composable ColumnScope.() -> Unit)?,
) {
    val density = LocalDensity.current
    val low = with(density) { LP.handleHeight.toPx() }
    val middle = low + with(density) { optionsWidth.toPx() }
    val stops = SheetRule.stops(room.toFloat(), low, middle, middle + if (sliders != null) with(density) { SLIDERS_WIDTH.toPx() } else 0f, with(density) { MIN_PAGE_SIDE.toPx() })
    SideEffect { sheet.fit(stops) }
    val slidersWidth = with(density) { (stops.high - stops.middle).toDp() }
    val grow = if (right) -1f else 1f
    val shape = if (right) RoundedCornerShape(topStart = LP.sheetCorner, bottomStart = LP.sheetCorner) else RoundedCornerShape(topEnd = LP.sheetCorner, bottomEnd = LP.sheetCorner)
    Box(
        modifier.fillMaxHeight()
            .layout { m, c ->
                val w = sheet.size.roundToInt().coerceIn(0, c.maxWidth)
                m.measure(c.copy(minWidth = w, maxWidth = w)).let { layout(w, it.height) { it.place(0, 0) } }
            }
            .framed(shape, upright = false, right).notWhileDrawing(graph)
            .draggable(rememberDraggableState { sheet.drag(it * grow) }, Orientation.Horizontal, onDragStopped = { sheet.letGo(it * grow) }),
    ) {
        Row(Modifier.wrapContentWidth(if (right) Alignment.Start else Alignment.End, unbounded = true)) {
            val opts: @Composable () -> Unit = { Box(Modifier.width(optionsWidth).fillMaxHeight().hushed(sheet.at == SheetAt.LOW)) { options() } }
            val more: @Composable () -> Unit = {
                if (sliders != null && stops.high > stops.middle) Column(
                    Modifier.width(slidersWidth).fillMaxHeight().hushed(sheet.at != SheetAt.HIGH).verticalScroll(rememberScrollState()), content = sliders)
            }
            if (right) { Handle(sheet, upright = false); opts(); more() } else { more(); opts(); Handle(sheet, upright = false) }
        }
    }
}

/** About what the tools and the options need, for the first frame only. */
private val OPTIONS_GUESS = 216.dp
private val MIN_PAGE = 200.dp
private val MIN_PAGE_SIDE = 240.dp
private val SLIDERS_WIDTH = 320.dp
