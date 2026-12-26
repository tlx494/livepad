package com.danielodea.livepad.ui

import android.animation.ValueAnimator
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.MicRoute
import com.danielodea.livepad.core.Scribble
import com.danielodea.livepad.protocol.Segment
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.local.MicNotePopover
import com.danielodea.livepad.ui.local.UNPAIRED_ALPHA
import com.danielodea.livepad.ui.local.micUsable
import com.danielodea.livepad.ui.local.rememberMicToggle
import com.danielodea.livepad.ui.theme.Contrast
import com.danielodea.livepad.ui.theme.LP
import kotlinx.coroutines.delay

/*
 * What he says: the words, and while it listens his voice as handwriting (Scribble) beside the mic
 * (`docs/tasks/round8-u-phone.md` 1; mockup `.archive/mic-r2`, "Shared row" and "Your words").
 */

/** The foot of the panel under the page: the words and the lane, Scribble while it listens, the mic. One fixed height. */
@Composable
fun SpeechRow(graph: AppGraph, segments: List<Segment>, review: Boolean, onOpenTranscript: () -> Unit, lane: @Composable (Modifier) -> Unit) {
    Row(
        // two lines of words, or one and the lane, at the phone's text size
        Modifier.fillMaxWidth().height(LP.speechRowHeight * LocalDensity.current.fontScale.coerceIn(1f, 1.5f)).padding(horizontal = LP.gapL),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(LP.gapS),
    ) {
        Column(Modifier.weight(1f).fillMaxHeight()) {
            TranscriptLine(segments, review, Modifier.weight(1f).fillMaxWidth(), onOpenTranscript)
            lane(Modifier.fillMaxWidth())
        }
        ScribbleMark(graph)
        MicButton(graph)
    }
}

/** The newest words said, as many whole lines as fit; partial words dim. Tap opens the transcript. */
@Composable
fun TranscriptLine(segments: List<Segment>, review: Boolean, modifier: Modifier, onOpen: () -> Unit) {
    val last = segments.filter { it.text.isNotBlank() }.takeLast(3)
    val openLabel = stringResource(R.string.transcript_open)
    val style = MaterialTheme.typography.bodyLarge.copy(lineHeight = TRANSCRIPT_LINE)
    BoxWithConstraints(
        modifier.clickable(role = Role.Button, onClickLabel = openLabel) { onOpen() }.semantics { contentDescription = openLabel },
        contentAlignment = Alignment.CenterStart,
    ) {
        // at large text sideways the tools may leave room for the button only
        if (maxWidth < 96.dp) { Icon(painterResource(LpIcons.transcript), null, tint = LP.textDim, modifier = Modifier.size(LP.icon)); return@BoxWithConstraints }
        if (last.isEmpty()) {
            Text(stringResource(if (review) R.string.review_words_empty else R.string.transcript_empty), color = LP.textDim, style = style, maxLines = 2, overflow = TextOverflow.Ellipsis)
            return@BoxWithConstraints
        }
        val text = buildAnnotatedString {
            last.forEachIndexed { i, s ->
                if (i > 0) append(" ")
                withStyle(SpanStyle(color = if (s.final) LP.text else LP.textDim)) { append(s.text) }
            }
        }
        // the newest line is at the bottom: older lines leave at the top, never the words just said
        val line = with(LocalDensity.current) { TRANSCRIPT_LINE.toDp() }
        val lines = (maxHeight / line).toInt().coerceIn(1, 2)
        Box(Modifier.heightIn(max = line * lines).clipToBounds(), contentAlignment = Alignment.BottomStart) {
            Text(text, style = style, modifier = Modifier.wrapContentHeight(Alignment.Bottom, unbounded = true))
        }
    }
}

private val TRANSCRIPT_LINE = 22.sp

/**
 * His voice as handwriting in the pen's colour (core/Scribble.kt). There while the mic is on, and until the last loop
 * has run out after it. With the system's animations off: five dots that fill with the loudness, ten times a second.
 */
@Composable
fun ScribbleMark(graph: AppGraph) {
    val mic = graph.session.mic.collectAsState()
    val on by remember { derivedStateOf { mic.value.on } }
    val tools by graph.session.tools.collectAsState()
    val ink = Contrast.seen(LP.penColors[tools.colorIndex.coerceIn(LP.penColors.indices)], LP.surface, LP.text)
    val still = !ValueAnimator.areAnimatorsEnabled()
    val voice = remember { Scribble() }
    var there by remember { mutableStateOf(false) }
    // read while drawing only: a new frame draws this mark again and lays nothing out
    val frame = remember { mutableIntStateOf(0) }
    val dots = remember { mutableIntStateOf(0) }
    LaunchedEffect(on, still) {
        if (on) there = true
        if (still) {
            while (on) {
                voice.step(0.1f, Scribble.heard(mic.value.level), true)
                dots.intValue = Scribble.dots(voice.level)
                delay(100)
            }
            voice.clear(); there = false
            return@LaunchedEffect
        }
        var last = 0L
        while (on || !voice.empty) withFrameNanos { now ->
            // sixty a second are enough for it, also on a screen that shows more
            if (last != 0L && now - last < 12_000_000L) return@withFrameNanos
            voice.step(if (last == 0L) 0f else (now - last) / 1e9f, Scribble.heard(mic.value.level), on)
            last = now
            frame.intValue++
        }
        there = false
    }
    if (!there) return
    val path = remember { Path() }
    Canvas(Modifier.size(Scribble.WIDTH.dp, Scribble.HEIGHT.dp).graphicsLayer()) {
        val d = density
        if (still) {
            val n = dots.intValue
            for (i in 0 until Scribble.DOTS) {
                val c = Offset(size.width / 2 + (i - Scribble.DOTS / 2) * 14 * d, size.height / 2)
                if (i < n) drawCircle(ink, 4 * d, c) else drawCircle(ink.copy(alpha = 0.35f), 3.25f * d, c, style = Stroke(1.5f * d))
            }
            return@Canvas
        }
        frame.intValue
        handwriting(voice, path, ink)
    }
}

/** The line of [voice], fading to nothing at its left end. [path] is used again for every frame. */
internal fun DrawScope.handwriting(voice: Scribble, path: Path, ink: Color) {
    if (voice.size < 2) return
    val d = density
    path.rewind()
    path.moveTo(voice.x(0) * d, voice.y(0) * d)
    for (i in 1 until voice.size) path.lineTo(voice.x(i) * d, voice.y(i) * d)
    drawPath(path, Brush.horizontalGradient(listOf(ink.copy(alpha = 0f), ink), Scribble.FADE_FROM * d, size.width * Scribble.FADE_TO),
        style = Stroke(Scribble.LINE * d, cap = StrokeCap.Round, join = StrokeJoin.Round))
}

/** On: filled, with the square that stops it. Off: grey; dimmed when a tap can only say what it needs. */
@Composable
fun MicButton(graph: AppGraph) {
    val mic by graph.session.mic.collectAsState()
    MicButton(graph, mic.on, mic.by)
}

@Composable
private fun MicButton(graph: AppGraph, on: Boolean, by: MicRoute?) {
    val toggle = rememberMicToggle(graph)
    val usable = micUsable(graph)
    val label = stringResource(
        when {
            !on -> R.string.mic_off
            by == MicRoute.COMPUTER -> R.string.mic_on_computer
            by == MicRoute.PHONE -> R.string.mic_on_phone
            else -> R.string.mic_on
        },
    )
    Box(
        Modifier.size(LP.micSize).semantics { contentDescription = label }.clip(CircleShape).background(if (on) LP.text else LP.surface2)
            .then(if (on) Modifier else Modifier.border(1.dp, LP.line, CircleShape))
            .clickable(role = Role.Button, onClick = toggle),
        contentAlignment = Alignment.Center,
    ) {
        if (on) Box(Modifier.size(14.dp).clip(RoundedCornerShape(3.dp)).background(LP.surface))
        else Icon(painterResource(LpIcons.mic), null, tint = if (usable) LP.text else LP.text.copy(alpha = UNPAIRED_ALPHA), modifier = Modifier.size(LP.icon))
        MicNotePopover(graph, onStart = toggle)
    }
}
