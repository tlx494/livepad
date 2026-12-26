package com.danielodea.livepad.ui.kit

import androidx.annotation.DrawableRes
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.runtime.remember
import androidx.compose.material3.ripple
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.indication
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.platform.LocalDensity
import com.danielodea.livepad.R
import com.danielodea.livepad.ui.theme.LP

/**
 * The pieces every screen uses, in the Native look (`docs/design-native.md`). Colours are read from [LP] inside
 * each composable, so they follow light and dark.
 */
object LpIcons {
    @DrawableRes val pen = R.drawable.ic_pen
    @DrawableRes val highlighter = R.drawable.ic_highlighter
    @DrawableRes val eraser = R.drawable.ic_eraser
    @DrawableRes val examine = R.drawable.ic_examine
    @DrawableRes val undo = R.drawable.ic_undo
    @DrawableRes val redo = R.drawable.ic_redo
    @DrawableRes val mic = R.drawable.ic_mic
    @DrawableRes val micOff = R.drawable.ic_mic_off
    @DrawableRes val send = R.drawable.ic_send
    @DrawableRes val more = R.drawable.ic_more
    @DrawableRes val close = R.drawable.ic_close
    @DrawableRes val opacity = R.drawable.ic_opacity
    @DrawableRes val layersClear = R.drawable.ic_layers_clear
    @DrawableRes val fit = R.drawable.ic_fit
    @DrawableRes val transcript = R.drawable.ic_transcript
    @DrawableRes val scan = R.drawable.ic_scan
    @DrawableRes val offline = R.drawable.ic_offline
    @DrawableRes val check = R.drawable.ic_check
    @DrawableRes val add = R.drawable.ic_add
    @DrawableRes val expand = R.drawable.ic_expand
    @DrawableRes val gallery = R.drawable.ic_gallery
    @DrawableRes val refresh = R.drawable.ic_refresh
    @DrawableRes val back = R.drawable.ic_back
    @DrawableRes val dialpad = R.drawable.ic_dialpad
    @DrawableRes val torch = R.drawable.ic_torch
    @DrawableRes val torchOff = R.drawable.ic_torch_off
    @DrawableRes val eye = R.drawable.ic_eye
    @DrawableRes val eyeOff = R.drawable.ic_eye_off
    @DrawableRes val layers = R.drawable.ic_layers
    @DrawableRes val addPicture = R.drawable.ic_add_picture
    @DrawableRes val trash = R.drawable.ic_trash
    @DrawableRes val edit = R.drawable.ic_edit
    @DrawableRes val copy = R.drawable.ic_copy
    @DrawableRes val search = R.drawable.ic_search
    @DrawableRes val newDesign = R.drawable.ic_new_design
    @DrawableRes val folder = R.drawable.ic_folder
    @DrawableRes val download = R.drawable.ic_download
    @DrawableRes val arrowLeft = R.drawable.ic_arrow_left
    @DrawableRes val arrowRight = R.drawable.ic_arrow_right
    @DrawableRes val paste = R.drawable.ic_paste
    @DrawableRes val toFront = R.drawable.ic_to_front
    @DrawableRes val toBack = R.drawable.ic_to_back
    @DrawableRes val page = R.drawable.ic_page
    @DrawableRes val merge = R.drawable.ic_merge
    @DrawableRes val image = R.drawable.ic_image
    @DrawableRes val computer = R.drawable.ic_computer
    @DrawableRes val restore = R.drawable.ic_restore
    @DrawableRes val history = R.drawable.ic_history
    @DrawableRes val settings = R.drawable.ic_settings
    @DrawableRes val camera = R.drawable.ic_camera
    @DrawableRes val lock = R.drawable.ic_lock
    @DrawableRes val lockOpen = R.drawable.ic_lock_open
    @DrawableRes val refine = R.drawable.ic_refine
}

/** Tabular figures for every number that changes. */
val Tabular = TextStyle(fontFeatureSettings = "tnum")

/** The floating pill: fully round, surface 2, a shadow in light and a hairline in dark. One row. */
@Composable
fun Pill(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) {
    val shape = CircleShape
    val base = if (LP.isDark) modifier.border(1.dp, LP.line, shape) else modifier.shadow(6.dp, shape, ambientColor = LP.shadow, spotColor = LP.shadow)
    Row(
        base.clip(shape).background(LP.surface2).padding(horizontal = LP.gapXs),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

/** A thin vertical rule between groups inside a [Pill]. */
@Composable
fun PillDivider() {
    Box(Modifier.padding(horizontal = LP.gapXs).width(1.dp).height(22.dp).background(LP.line))
}

/** Icon toggle inside a pill: the chosen one in the accent. [label] is spoken. */
@Composable
fun PillButton(
    @DrawableRes icon: Int,
    label: String,
    selected: Boolean = false,
    enabled: Boolean = true,
    size: Dp = LP.target,
    onClick: () -> Unit,
) {
    val tint by animateColorAsState(
        when {
            !enabled -> LP.textDim.copy(alpha = 0.45f)
            selected -> LP.accent
            else -> LP.text
        },
        tween(LP.PRESS_MS, easing = LP.ease), label = "pill",
    )
    Box(
        Modifier.width(size).height(LP.target).clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = label) { onClick() }
            .semantics { contentDescription = label; this.selected = selected },
        contentAlignment = Alignment.Center,
    ) { Icon(painterResource(icon), null, tint = tint, modifier = Modifier.size(LP.icon)) }
}

/** A round icon button outside a pill (top bar, sheets). */
@Composable
fun LpIconButton(@DrawableRes icon: Int, label: String, enabled: Boolean = true, tint: Color = LP.text, small: Boolean = false, onClick: () -> Unit) {
    Box(
        Modifier.size(LP.target).clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = label) { onClick() }
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Icon(painterResource(icon), null, tint = if (enabled) tint else LP.textDim.copy(alpha = 0.45f), modifier = Modifier.size(if (small) 20.dp else LP.icon)) }
}

enum class Tone { NEUTRAL, ACCENT, TALLY, WARN }

/**
 * A chip: fully round, label size. NEUTRAL sits on surface with a hairline; ACCENT and WARN tint the text and the
 * line, never a filled slab; TALLY carries the amber dot. [onClose] adds a trailing close target.
 */
@Composable
fun LpChip(
    text: String,
    modifier: Modifier = Modifier,
    tone: Tone = Tone.NEUTRAL,
    @DrawableRes icon: Int? = null,
    closeLabel: String? = null,
    onClose: (() -> Unit)? = null,
    onClick: (() -> Unit)? = null,
) {
    val fg = when (tone) {
        Tone.NEUTRAL, Tone.TALLY -> LP.text
        Tone.ACCENT -> LP.accent
        Tone.WARN -> LP.warn
    }
    val line = when (tone) {
        Tone.NEUTRAL -> LP.line
        Tone.ACCENT -> LP.accent
        Tone.TALLY -> LP.tally
        Tone.WARN -> LP.warn
    }
    val bg = if (tone == Tone.WARN) LP.warnFill else LP.surface
    Row(
        modifier.heightIn(min = 36.dp).clip(CircleShape).background(bg).border(1.dp, line, CircleShape)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button) { onClick() } else Modifier)
            .padding(start = 12.dp, end = if (onClose != null) 0.dp else 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (tone == Tone.TALLY) StatusDot(LP.tally)
        if (icon != null) Icon(painterResource(icon), null, tint = fg, modifier = Modifier.size(18.dp))
        Text(text, color = fg, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 280.dp))
        if (onClose != null) {
            Box(
                Modifier.size(36.dp).clip(CircleShape).clickable(role = Role.Button, onClickLabel = closeLabel) { onClose() }
                    .semantics { contentDescription = closeLabel.orEmpty() },
                contentAlignment = Alignment.Center,
            ) { Icon(painterResource(LpIcons.close), null, tint = LP.textDim, modifier = Modifier.size(18.dp)) }
        }
    }
}

/** A text button with a hairline and no fill (Send, Add A$2). The accent is for the text only when [accent]. */
@Composable
fun OutlineButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, accent: Boolean = false,
                  @DrawableRes icon: Int? = null, onClick: () -> Unit) {
    val fg = when {
        !enabled -> LP.textDim.copy(alpha = 0.6f)
        accent -> LP.accent
        else -> LP.text
    }
    // the whole 48 dp takes the tap, the outline inside it shows the press
    val press = remember { MutableInteractionSource() }
    Box(Modifier.defaultMinSize(minHeight = LP.target).clickable(press, null, enabled = enabled, role = Role.Button) { onClick() },
        contentAlignment = Alignment.Center) {
        Row(
            modifier.heightIn(min = 36.dp).clip(CircleShape).border(BorderStroke(1.dp, if (enabled) LP.line else LP.line.copy(alpha = 0.5f)), CircleShape)
                .indication(press, ripple()).padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
        ) {
            if (icon != null) Icon(painterResource(icon), null, tint = fg, modifier = Modifier.size(18.dp))
            Text(text, color = fg, style = MaterialTheme.typography.labelLarge, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Connection and state dot. */
@Composable
fun StatusDot(color: Color, size: Dp = 8.dp) {
    Box(Modifier.size(size).clip(CircleShape).background(color))
}

/** A thin level: [fraction] of the track in [color]. */
@Composable
fun LevelMeter(fraction: Float, color: Color, modifier: Modifier = Modifier) {
    val track = LP.surface3
    Canvas(modifier.height(LP.levelHeight)) {
        val r = androidx.compose.ui.geometry.CornerRadius(size.height / 2, size.height / 2)
        drawRoundRect(track, cornerRadius = r)
        val w = size.width * fraction.coerceIn(0f, 1f)
        if (w > 0f) drawRoundRect(color, size = androidx.compose.ui.geometry.Size(w, size.height), cornerRadius = r)
    }
}

/** `m:ss` in caption size, tabular figures, text dim. */
@Composable
fun TimecodeText(ms: Long, modifier: Modifier = Modifier, color: Color = LP.textDim) {
    Text(Readout.timecode(ms), modifier = modifier, color = color,
        style = MaterialTheme.typography.labelSmall.merge(Tabular).copy(color = color), maxLines = 1)
}

/** The empty or numbered badge that ties a mark to its words. */
@Composable
fun Badge(number: Int?, modifier: Modifier = Modifier, examine: Boolean = false) {
    val accent = LP.accent
    Box(modifier.size(20.dp), contentAlignment = Alignment.Center) {
        Canvas(Modifier.size(20.dp)) {
            val r = size.minDimension / 2
            if (number == null) {
                drawCircle(accent.copy(alpha = 0.5f), r - 1.dp.toPx(), style = Stroke(1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(3f, 3f))))
            }
        }
        if (number != null) {
            Box(
                Modifier.size(20.dp).clip(CircleShape).background(if (examine) LP.accent else LP.surface2)
                    .border(1.5.dp, LP.accent, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Text("$number", color = if (examine) LP.surface else LP.text,
                    style = MaterialTheme.typography.labelMedium.merge(Tabular).copy(fontWeight = FontWeight.SemiBold))
            }
        }
    }
}

/** A list row: optional leading content, a title, an optional dim subtitle, optional trailing content. */
@Composable
fun ListRow(
    title: String,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    onClick: (() -> Unit)? = null,
) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 56.dp)
            .then(if (onClick != null) Modifier.clickable { onClick() } else Modifier)
            .padding(horizontal = LP.gapL, vertical = LP.gapS),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(LP.gapM),
    ) {
        leading?.invoke()
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.bodySmall)
        }
        trailing?.invoke()
    }
}

/** A bottom sheet in the look: surface 2, radius 14, a heading. Content scrolls inside when it needs to. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SheetFrame(title: String, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = LP.surface2,
        contentColor = LP.text,
        shape = RoundedCornerShape(topStart = LP.corner, topEnd = LP.corner),
    ) {
        Column(Modifier.navigationBarsPadding().imePadding()) {
            Text(title, style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.padding(horizontal = LP.gapL).padding(bottom = LP.gapS))
            content()
        }
    }
}

/** Ask before something that loses work. [destructive] puts the confirm word in warn. */
@Composable
fun ConfirmDialog(
    title: String,
    body: String?,
    confirm: String,
    dismiss: String,
    destructive: Boolean = false,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = LP.surface2,
        shape = RoundedCornerShape(LP.corner),
        title = { Text(title, style = MaterialTheme.typography.titleMedium) },
        text = body?.let { { Text(it, style = MaterialTheme.typography.bodyLarge) } },
        confirmButton = {
            TextButton(onClick = { onConfirm(); onDismiss() }) {
                Text(confirm, color = if (destructive) LP.warn else LP.accent, style = MaterialTheme.typography.labelLarge)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(dismiss, color = LP.text, style = MaterialTheme.typography.labelLarge) } },
    )
}

/** Places a popover centred above its anchor, kept inside the window. */
private class AboveAnchor(private val gapPx: Int) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
        val x = (anchorBounds.center.x - popupContentSize.width / 2).coerceIn(0, (windowSize.width - popupContentSize.width).coerceAtLeast(0))
        val y = (anchorBounds.top - popupContentSize.height - gapPx).coerceAtLeast(0)
        return IntOffset(x, y)
    }
}

/** A small popover above its anchor: surface 2, radius 14, a shadow in light and a hairline in dark. */
@Composable
fun AbovePopover(onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val gap = with(LocalDensity.current) { LP.gapS.roundToPx() }
    Popup(popupPositionProvider = AboveAnchor(gap), onDismissRequest = onDismiss, properties = PopupProperties(focusable = true)) {
        val shape = RoundedCornerShape(LP.corner)
        val frame = if (LP.isDark) Modifier.border(1.dp, LP.line, shape) else Modifier.shadow(8.dp, shape, ambientColor = LP.shadow, spotColor = LP.shadow)
        Column(frame.clip(shape).background(LP.surface2), content = content)
    }
}

/**
 * A slider in the look: a thin line and a ring, the same as the sliders beside the options (ui/steer/SteerTrack.kt).
 * [steps] as in Material (0 = continuous; n = n stops between the ends). [label] is spoken. 48 dp tall to touch.
 */
@Composable
fun LpSlider(
    value: Float,
    onValueChange: (Float) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    valueRange: ClosedFloatingPointRange<Float> = 0f..1f,
    steps: Int = 0,
    enabled: Boolean = true,
    onDone: () -> Unit = {},
) {
    val track = LP.surface3
    val ink = if (enabled) LP.text else LP.textDim.copy(alpha = 0.45f)
    val fill = LP.surface
    val onChange by androidx.compose.runtime.rememberUpdatedState(onValueChange)
    val done by androidx.compose.runtime.rememberUpdatedState(onDone)
    val span = valueRange.endInclusive - valueRange.start
    fun snap(f: Float): Float {
        val c = f.coerceIn(0f, 1f)
        val q = if (steps > 0) kotlin.math.round(c * (steps + 1)) / (steps + 1) else c
        return valueRange.start + q * span
    }
    val fraction = if (span <= 0f) 0f else ((value - valueRange.start) / span).coerceIn(0f, 1f)
    val thumbR = with(LocalDensity.current) { 10.dp.toPx() }
    Canvas(
        modifier.heightIn(min = LP.target).fillMaxWidth()
            .semantics {
                contentDescription = label
                progressBarRangeInfo = androidx.compose.ui.semantics.ProgressBarRangeInfo(value, valueRange, steps)
                if (enabled) setProgress { v -> onChange(v.coerceIn(valueRange.start, valueRange.endInclusive)); done(); true }
            }
            .pointerInput(valueRange, steps, enabled) {
                if (enabled) detectTapGestures { o -> onChange(snap((o.x - thumbR) / (size.width - 2 * thumbR))); done() }
            }
            .pointerInput(valueRange, steps, enabled) {
                if (enabled) detectHorizontalDragGestures(onDragEnd = { done() }, onDragCancel = { done() }) { change, _ -> onChange(snap((change.position.x - thumbR) / (size.width - 2 * thumbR))) }
            },
    ) {
        val y = size.height / 2
        val h = 3.dp.toPx()
        val w = size.width - 2 * thumbR
        drawRoundRect(track, androidx.compose.ui.geometry.Offset(thumbR, y - h / 2), androidx.compose.ui.geometry.Size(w, h), androidx.compose.ui.geometry.CornerRadius(h / 2, h / 2))
        val at = androidx.compose.ui.geometry.Offset(thumbR + w * fraction, y)
        val stroke = 2.dp.toPx()
        drawCircle(fill, thumbR - stroke / 2, at)
        drawCircle(ink, thumbR - stroke / 2, at, style = androidx.compose.ui.graphics.drawscope.Stroke(stroke))
    }
}

/** A whole screen with one job: a back arrow, a heading, then the content. No bar, no rule. */
@Composable
fun PlainScreen(title: String, onBack: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().background(LP.surface).safeDrawingPadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = LP.gapXs, vertical = LP.gapXs), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(LP.gapXs)) {
            LpIconButton(LpIcons.back, stringResource(R.string.feat_back), onClick = onBack)
            Text(title, style = MaterialTheme.typography.headlineSmall, color = LP.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        content()
    }
}

/** A large square choice: an icon over its name. */
@Composable
fun ChoiceTile(@DrawableRes icon: Int, label: String, side: Dp, onClick: () -> Unit) {
    Column(
        Modifier.size(side).clip(RoundedCornerShape(LP.corner)).background(LP.surface2).clickable(role = Role.Button) { onClick() },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(LP.gapL, Alignment.CenterVertically),
    ) {
        Icon(painterResource(icon), null, tint = LP.text, modifier = Modifier.size(side * 0.3f))
        Text(label, style = MaterialTheme.typography.titleMedium, color = LP.text)
    }
}
