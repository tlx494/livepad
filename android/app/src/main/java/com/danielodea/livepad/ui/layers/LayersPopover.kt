package com.danielodea.livepad.ui.layers

import android.graphics.Bitmap
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.LayerList
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.ui.kit.LpIconButton
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.LpMenu
import com.danielodea.livepad.ui.kit.LpSlider
import com.danielodea.livepad.ui.kit.MenuItem
import com.danielodea.livepad.ui.kit.OutlineButton
import com.danielodea.livepad.ui.local.AnchoredPopover
import com.danielodea.livepad.ui.theme.LP
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** What the page is made of, newest on top: an eye for each, and what else can be done to it. The page stays in view. */
@Composable
fun LayersPopover(graph: AppGraph, onDismiss: () -> Unit) {
    val state by graph.session.state.collectAsState()
    val st = state ?: return
    val page = st.currentPageId
    val rows = remember(st.strokes, st.layers, st.images, st.pages, page) { LayerList.rows(st, page) }
    val pictures = rows.filterIsInstance<LayerList.Row.Image>()
    AnchoredPopover(onDismiss, alignEnd = true) {
        Column(Modifier.width(296.dp).heightIn(max = 380.dp).verticalScroll(rememberScrollState()).padding(vertical = LP.gapS)) {
            // also in the lane, where a long answer can push it out of sight
            LayerList.oldInk(st, page)?.let { old ->
                OutlineButton(stringResource(if (old.on) R.string.show_old_ink else R.string.clear_old_ink), Modifier.padding(start = LP.gapM)) { graph.session.switchOldInk() }
            }
            for (row in rows) key(row.id) {
                val name = when (row) {
                    is LayerList.Row.Ink -> when {
                        row.newest && rows.none { it is LayerList.Row.Ink && !it.newest } -> stringResource(R.string.layer_ink)
                        row.newest -> stringResource(R.string.layer_new_ink)
                        else -> stringResource(R.string.layer_ink_round_fmt, row.layer.n)
                    }
                    is LayerList.Row.Image -> if (pictures.size == 1) stringResource(R.string.layer_picture) else stringResource(R.string.layer_picture_fmt, pictures.size - pictures.indexOf(row))
                    is LayerList.Row.Picked -> stringResource(R.string.layer_picked)
                }
                LayerRow(graph, st, row, name, onDismiss)
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun LayerRow(graph: AppGraph, st: SessionState, row: LayerList.Row, name: String, onDismiss: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    val merge = stringResource(R.string.layer_merge)
    val delete = stringResource(R.string.feat_delete)
    val takeOut = stringResource(R.string.option_take_out)
    val items: List<MenuItem?> = when (row) {
        is LayerList.Row.Ink -> if (row.newest) emptyList() else listOf(
            MenuItem(LpIcons.merge, merge) { graph.session.mergeLayer(row.id) }, null,
            MenuItem(LpIcons.trash, delete, danger = true) { graph.session.deleteLayer(row.id) })
        is LayerList.Row.Image -> graph.commands.pictureMenu(row.id, graph.hand)
        is LayerList.Row.Picked -> listOf(MenuItem(LpIcons.close, takeOut) { graph.session.clearUnderlay() })
    }
    Box {
        Row(
            Modifier.fillMaxWidth().combinedClickable(onLongClick = { if (items.isNotEmpty()) menu = true }) {
                if (row is LayerList.Row.Image && !row.hidden) { graph.hand.take(row.id); onDismiss() } else if (items.isNotEmpty()) menu = true
            }.padding(start = LP.gapM),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LayerThumb(graph, st, row, Modifier.size(40.dp).alpha(if (row.hidden) 0.4f else 1f))
            Text(name, style = MaterialTheme.typography.labelLarge, color = if (row.hidden) LP.textDim else LP.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(start = LP.gapM))
            if (items.isNotEmpty()) LpIconButton(LpIcons.more, stringResource(R.string.gallery_menu_fmt, name), tint = LP.textDim) { menu = true }
            LpIconButton(if (row.hidden) LpIcons.eyeOff else LpIcons.eye, stringResource(if (row.hidden) R.string.layer_show_fmt else R.string.layer_hide_fmt, name), tint = LP.textDim) {
                graph.session.showLayers(listOf(row.id), row.hidden)
            }
        }
        if (menu) LpMenu(items, onDismiss = { menu = false })
    }
    if (row is LayerList.Row.Picked && !row.hidden) {
        var local by remember(row.optionId, row.opacity) { mutableFloatStateOf(row.opacity.toFloat()) }
        LpSlider(value = local, onValueChange = { local = it; graph.session.setUnderlayOpacity(it) }, label = stringResource(R.string.opacity_desc),
            valueRange = 0f..1f, modifier = Modifier.padding(start = 64.dp, end = LP.gapL))
    }
}

/** Only this layer, on paper. */
@Composable
private fun LayerThumb(graph: AppGraph, st: SessionState, row: LayerList.Row, modifier: Modifier) {
    val bmp by produceState<Bitmap?>(null, row) {
        value = withContext(Dispatchers.Default) { runCatching { graph.localRender.layer(st, st.currentPageId, row, 160) }.getOrNull() }
    }
    val shape = RoundedCornerShape(8.dp)
    Box(modifier.clip(shape).background(LP.paper).border(1.dp, LP.line, shape), contentAlignment = Alignment.Center) {
        bmp?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize()) }
    }
}
