package com.danielodea.livepad.ui.local

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.Need
import com.danielodea.livepad.R
import com.danielodea.livepad.ui.kit.OutlineButton
import com.danielodea.livepad.ui.theme.LP

/*
 * Round 4 (U): the phone without a computer. Nothing floats over the page. What needs a paired computer says so
 * where it lives: the options area in words, the other controls dimmed, with a popover on the control when tapped.
 */

/** True while a computer is paired (it may be offline). Set by the canvas screen from the stored pairing. */
val LocalPaired = staticCompositionLocalOf { false }

/** True while the open design lives on the paired computer, so options, Send and Examine can work on it. */
val LocalAtHome = staticCompositionLocalOf { true }

/** How a control that needs a computer looks with none paired: there, readable, plainly off. */
const val UNPAIRED_ALPHA = 0.38f

/**
 * A control that needs a paired computer. [content] gets the modifier that dims it and `act`: paired, `act` runs
 * the action; unpaired, it opens a popover on the control that says [reason] and offers pairing.
 */
@Composable
fun ComputerControl(
    graph: AppGraph,
    @StringRes reason: Int,
    modifier: Modifier = Modifier,
    content: @Composable (dim: Modifier, act: (() -> Unit) -> Unit) -> Unit,
) {
    val paired = LocalPaired.current && LocalAtHome.current
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        content(if (paired) Modifier else Modifier.alpha(UNPAIRED_ALPHA)) { action -> if (paired) action() else { open = true; graph.session.needed(Need.COMPUTER) } }
        if (open && !paired) NeedsComputerPopover(graph, reason) { open = false }
    }
}

/** What is needed, and the button that gets it. */
@Composable
fun NeedsComputerPopover(graph: AppGraph, @StringRes reason: Int, alignEnd: Boolean = false, onDismiss: () -> Unit) {
    if (LocalPaired.current) {
        NotePopover(elsewhere(graph), onDismiss, alignEnd) { CopyHere(graph, onDismiss) }
        return
    }
    NotePopover(stringResource(reason), onDismiss, alignEnd) {
        OutlineButton(stringResource(R.string.local_pair), accent = true) { onDismiss(); graph.actions.openPairing() }
    }
}

/** A sentence and, under it, what can be done about it. */
@Composable
fun NotePopover(text: String, onDismiss: () -> Unit, alignEnd: Boolean = false, actions: @Composable ColumnScope.() -> Unit = {}) {
    AnchoredPopover(onDismiss, alignEnd) {
        // the button brings 6 dp of its own below
        Column(Modifier.widthIn(max = 280.dp).padding(start = LP.gapL, end = LP.gapL, top = LP.gapL, bottom = LP.gapM), verticalArrangement = Arrangement.spacedBy(LP.gapS)) {
            Text(text, color = LP.text, style = MaterialTheme.typography.bodyLarge)
            actions()
        }
    }
}

/** Where the open design lives, when that is not the paired computer. */
@Composable
private fun elsewhere(graph: AppGraph): String {
    val home by graph.session.home.collectAsState()
    return home?.let { stringResource(R.string.lives_on_fmt, graph.commands.nameOf(it)) } ?: stringResource(R.string.lives_here)
}

/** Makes a copy that lives on the paired computer, and opens it. */
@Composable
private fun CopyHere(graph: AppGraph, then: () -> Unit = {}) {
    val computer by graph.syncer.computer.collectAsState()
    val to = computer?.takeIf { it.computerId != null } ?: return
    OutlineButton(stringResource(R.string.copy_to_fmt, graph.commands.nameOf(to)), accent = true) { then(); graph.session.id?.let { graph.commands.copyTo(it, to, thenOpen = true) } }
}

/** The options area when the open design lives somewhere else. */
@Composable
fun OptionsElsewhere(graph: AppGraph, edge: Dp, modifier: Modifier) = NextStep(elsewhere(graph), edge, modifier) { CopyHere(graph) }

/** The options area with no computer paired: what to do, and the button that does it. */
@Composable
fun OptionsNeedComputer(graph: AppGraph, edge: Dp, modifier: Modifier) = NextStep(stringResource(R.string.need_options), edge, modifier) {
    OutlineButton(stringResource(R.string.local_pair), accent = true) { graph.actions.openPairing() }
}

/** One line and at most one button, [edge] in from the panel's own edge as the options are. */
@Composable
private fun NextStep(text: String, edge: Dp, modifier: Modifier, button: @Composable () -> Unit) {
    Column(modifier.padding(horizontal = edge, vertical = LP.gapS), verticalArrangement = Arrangement.spacedBy(LP.gapXs)) {
        Text(text, color = LP.textDim, style = MaterialTheme.typography.bodyMedium)
        button()
    }
}

/**
 * Where a popover goes: centred on its anchor ([alignEnd]: its right edge on the anchor's, clear of what is beside it), above it when it fits there, else below, else on the roomier side;
 * always [margin] inside the window.
 */
fun place(anchor: IntRect, window: IntSize, content: IntSize, gap: Int, margin: Int, alignEnd: Boolean = false): IntOffset {
    val x = (if (alignEnd) anchor.right - content.width else anchor.center.x - content.width / 2).coerceIn(margin, (window.width - content.width - margin).coerceAtLeast(margin))
    val above = anchor.top - gap - content.height
    val below = anchor.bottom + gap
    val y = when {
        above >= margin -> above
        below + content.height <= window.height - margin -> below
        anchor.top > window.height - anchor.bottom -> above
        else -> below
    }
    return IntOffset(x, y.coerceIn(margin, (window.height - content.height - margin).coerceAtLeast(margin)))
}

private class OnAnchor(private val gap: Int, private val margin: Int, private val alignEnd: Boolean) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize) =
        place(anchorBounds, windowSize, popupContentSize, gap, margin, alignEnd)
}

/** A popover on its parent: surface 2, radius 14, a shadow in light and a hairline in dark (design-native.md). */
@Composable
fun AnchoredPopover(onDismiss: () -> Unit, alignEnd: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    val density = LocalDensity.current
    val provider = remember(density, alignEnd) { with(density) { OnAnchor(LP.gapS.roundToPx(), LP.gapM.roundToPx(), alignEnd) } }
    Popup(popupPositionProvider = provider, onDismissRequest = onDismiss, properties = PopupProperties(focusable = true)) {
        val shape = RoundedCornerShape(LP.corner)
        val frame = if (LP.isDark) Modifier.border(1.dp, LP.line, shape)
        else Modifier.shadow(8.dp, shape, ambientColor = LP.shadow, spotColor = LP.shadow)
        Column(frame.clip(shape).background(LP.surface2), content = content)
    }
}
