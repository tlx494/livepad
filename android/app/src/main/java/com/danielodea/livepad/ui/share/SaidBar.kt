package com.danielodea.livepad.ui.share

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.ui.Said
import com.danielodea.livepad.ui.theme.LP

/** "Deleted" and Undo, at the foot of the gallery and of the pages. On the canvas the lane says it. */
@Composable
fun SaidBar(graph: AppGraph, modifier: Modifier = Modifier) {
    val said by graph.sayer.said.collectAsState()
    // the words stay while it fades
    val last = remember { arrayOfNulls<Said>(1) }
    said?.let { last[0] = it }
    AnimatedVisibility(said != null, modifier, enter = fadeIn(tween(LP.POP_MS, easing = LP.ease)), exit = fadeOut(tween(LP.POP_MS, easing = LP.ease))) {
        val s = last[0] ?: return@AnimatedVisibility
        val frame = if (LP.isDark) Modifier.border(1.dp, LP.line, CircleShape) else Modifier.shadow(6.dp, CircleShape, ambientColor = LP.shadow, spotColor = LP.shadow)
        Row(
            frame.clip(CircleShape).background(LP.surface2).heightIn(min = LP.target).padding(start = 20.dp, end = if (s.action == null) 20.dp else LP.gapXs)
                .semantics { liveRegion = LiveRegionMode.Polite },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(LP.gapXs),
        ) {
            Text(s.text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 240.dp))
            if (s.action != null) TextButton(onClick = { s.run?.invoke() }) { Text(s.action, color = LP.accent, style = MaterialTheme.typography.labelLarge) }
        }
    }
}
