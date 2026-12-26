package com.danielodea.livepad.ui.pages

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.PageThumbKey
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.ui.kit.LpIconButton
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.LpMenu
import com.danielodea.livepad.ui.kit.NameField
import com.danielodea.livepad.ui.rememberBitmap
import com.danielodea.livepad.ui.share.SaidBar
import com.danielodea.livepad.ui.share.SheetShape
import com.danielodea.livepad.ui.share.Thumb
import com.danielodea.livepad.ui.theme.LP

/** The design's pages: open, add, name, copy, move, clear, delete. [naming]: the page whose name opens for typing. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PagesSheet(graph: AppGraph, naming: String?, onClose: () -> Unit) {
    val state by graph.session.state.collectAsState()
    val st = state ?: return onClose()
    ModalBottomSheet(onDismissRequest = onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = LP.surface2, shape = SheetShape) {
        Box(Modifier.navigationBarsPadding().imePadding()) {
            Column {
                Row(Modifier.fillMaxWidth().padding(start = LP.gapL, end = LP.gapXs), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.feat_pages), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                    LpIconButton(LpIcons.add, stringResource(R.string.pages_add)) { graph.session.addPage(); onClose() }
                }
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(110.dp),
                    contentPadding = PaddingValues(start = LP.gapL, end = LP.gapL, top = LP.gapS, bottom = LP.gapXl),
                    horizontalArrangement = Arrangement.spacedBy(LP.gapL),
                    modifier = Modifier.fillMaxWidth().heightIn(max = 560.dp),
                ) {
                    itemsIndexed(st.pages, key = { _, p -> p.id }) { i, page -> PageCard(graph, st, page, i, naming == page.id, onClose, Modifier.animateItem()) }
                }
            }
            SaidBar(graph, Modifier.align(Alignment.BottomCenter).padding(LP.gapL))
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PageCard(graph: AppGraph, st: SessionState, page: Page, i: Int, startNaming: Boolean, onClose: () -> Unit, modifier: Modifier) {
    val url = graph.api.pageThumbUrl(st.id, page.id)?.let { "$it&v=${PageThumbKey.of(st, page.id)}" }
    val bmp by rememberBitmap(graph.images, url)
    val label = page.title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.pages_page_fmt, i + 1)
    val current = page.id == st.currentPageId
    var menu by remember { mutableStateOf(false) }
    var naming by remember { mutableStateOf(startNaming) }
    Column(modifier.fillMaxWidth()) {
        Box(Modifier.clip(RoundedCornerShape(LP.corner)).combinedClickable(role = Role.Button, onLongClick = { menu = true }) { graph.session.selectPage(page.id); onClose() }) {
            Thumb(bmp, marked = current, modifier = Modifier.fillMaxWidth().aspectRatio(page.aspect.toFloat().coerceIn(0.4f, 2.5f)), label = label)
        }
        Row(Modifier.height(LP.target), verticalAlignment = Alignment.CenterVertically) {
            if (naming) NameField(label, MaterialTheme.typography.labelLarge, Modifier.weight(1f)) { name -> naming = false; name?.let { graph.session.renamePage(page.id, it) } }
            else Text(label, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).clickable(onClickLabel = stringResource(R.string.feat_rename)) { naming = true })
            Box {
                LpIconButton(LpIcons.more, stringResource(R.string.gallery_menu_fmt, label), tint = LP.textDim) { menu = true }
                if (menu) LpMenu(graph.commands.pageMenu(st, page.id, rename = { naming = true }, export = { graph.session.selectPage(page.id); graph.actions.sharePage() }), onDismiss = { menu = false })
            }
        }
    }
}
