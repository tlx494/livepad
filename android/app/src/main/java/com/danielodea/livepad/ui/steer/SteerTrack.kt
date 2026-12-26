package com.danielodea.livepad.ui.steer

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.danielodea.livepad.R
import com.danielodea.livepad.core.SteerRow
import com.danielodea.livepad.ui.theme.LP
import kotlin.math.abs
import kotlin.math.roundToInt

/** How high a slider with its words is: the words at the phone's text size, and a finger's target for the handle. */
val steerRowHeight: Dp @Composable get() = with(LocalDensity.current) { 18.sp.toDp() } + 32.dp

/**
 * One slider: its two ends in words, a thin line and a ring. [read] is marked where the AI saw the picture. The
 * whole row takes the finger: near the handle it is taken hold of, elsewhere the handle comes to the finger.
 * Nothing is sent before he lets go. Twice quickly: back to what the AI read.
 */
@Composable
fun SteerTrack(
    low: String,
    high: String,
    label: String,
    value: Int,
    read: Int,
    locked: Boolean,
    onSet: (Int) -> Unit,
    onReset: () -> Unit,
    modifier: Modifier = Modifier,
    title: String? = null,
) {
    var held by remember { mutableStateOf<Int?>(null) }
    var down by remember { mutableStateOf(false) }
    // after letting go the handle stays where he left it until the new value is there
    LaunchedEffect(value, down) { if (!down) { kotlinx.coroutines.delay(150); held = null } }
    val at by animateFloatAsState((held ?: value).toFloat(), if (held != null) snap() else tween(LP.SHEET_MS, easing = LP.ease), label = "steer")
    val current by rememberUpdatedState(value)
    val set by rememberUpdatedState(onSet)
    val reset by rememberUpdatedState(onReset)
    val ringR = with(LocalDensity.current) { RING.toPx() }
    val grab = with(LocalDensity.current) { (LP.target / 2 + 4.dp).toPx() }
    val resetWord = stringResource(R.string.steer_reset)

    Box(
        modifier.fillMaxWidth().height(steerRowHeight)
            .clearAndSetSemantics {
                contentDescription = label
                progressBarRangeInfo = ProgressBarRangeInfo(value.toFloat(), 0f..100f)
                setProgress { v -> set(v.roundToInt().coerceIn(0, 100)); true }
                customActions = listOf(CustomAccessibilityAction(resetWord) { reset(); true })
            }
            .pointerInput(Unit) {
                detectTapGestures(
                    onDoubleTap = { held = null; reset() },
                    onTap = { o -> if (o.y !in 0f..size.height.toFloat()) return@detectTapGestures; val v = SteerRow.valueAt(o.x, ringR, size.width - 2 * ringR); held = v; down = false; set(v) },
                )
            }
            .pointerInput(Unit) {
                var off = 0f
                detectHorizontalDragGestures(
                    onDragStart = { o ->
                        val x = ringR + (size.width - 2 * ringR) * (held ?: current) / 100f
                        off = if (abs(o.x - x) <= grab) o.x - x else 0f
                        down = true
                        held = held ?: current
                    },
                    onDragEnd = { held?.let(set); down = false },
                    onDragCancel = { down = false },
                ) { change, _ ->
                    change.consume()
                    held = SteerRow.valueAt(change.position.x - off, ringR, size.width - 2 * ringR)
                }
            },
    ) {
        Row(Modifier.fillMaxWidth().padding(horizontal = RING), horizontalArrangement = Arrangement.SpaceBetween) {
            End(low)
            if (title != null) Text(title, style = MaterialTheme.typography.labelLarge, color = LP.text, maxLines = 1, softWrap = false)
            End(high)
        }
        val line = LP.surface3
        val dim = LP.textDim
        val ink = LP.text
        val fill = LP.surface
        Canvas(Modifier.fillMaxSize()) {
            val y = size.height - 17.dp.toPx()
            val w = size.width - 2 * ringR
            fun x(v: Float) = ringR + w * v / 100f
            val h = 3.dp.toPx()
            drawRoundRect(line, Offset(ringR, y - h / 2), Size(w, h), CornerRadius(h / 2))
            if (SteerRow.marked(at.roundToInt(), read)) {
                val m = 2.dp.toPx()
                val tall = 12.dp.toPx()
                drawRoundRect(dim, Offset(x(read.toFloat()) - m / 2, y - tall / 2), Size(m, tall), CornerRadius(m / 2))
            }
            val c = Offset(x(at), y)
            val stroke = 2.dp.toPx()
            drawCircle(if (locked) ink else fill, ringR - stroke / 2, c)
            drawCircle(ink, ringR - stroke / 2, c, style = Stroke(stroke))
        }
    }
}

private val RING = 10.dp

/** One end's word. Another word fades over it. */
@Composable
private fun End(word: String) {
    Crossfade(word, animationSpec = tween(LP.SHEET_MS, easing = LP.ease), label = "end") {
        Text(it, style = MaterialTheme.typography.labelMedium, color = LP.textDim, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
