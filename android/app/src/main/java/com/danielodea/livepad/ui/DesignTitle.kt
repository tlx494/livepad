package com.danielodea.livepad.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.LpMenu
import com.danielodea.livepad.ui.kit.NameField
import com.danielodea.livepad.ui.kit.Tabular
import com.danielodea.livepad.ui.theme.LP

/** The design's name, with [sub] small under it: a tap changes it where it stands; the arrow beside it, or a long press, opens its menu. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun DesignTitle(graph: AppGraph, state: SessionState, modifier: Modifier, sub: String? = null) {
    var naming by remember(state.id) { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    val style = MaterialTheme.typography.titleMedium
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        if (naming) {
            NameField(state.title, style, Modifier.weight(1f, fill = false).padding(start = LP.gapXs)) { name -> naming = false; name?.let { graph.commands.rename(state.id, it) } }
            return@Row
        }
        Column(
            Modifier.weight(1f, fill = false).heightIn(min = LP.target)
                .combinedClickable(role = Role.Button, onClickLabel = stringResource(R.string.feat_rename), onLongClick = { menu = true }) { naming = true }
                .padding(start = LP.gapXs),
            verticalArrangement = Arrangement.Center,
        ) {
            Text(state.title, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (sub != null) Text(sub, style = MaterialTheme.typography.bodySmall.merge(Tabular), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        val label = stringResource(R.string.design_menu)
        Box(Modifier.height(LP.target).width(32.dp).clip(CircleShape).clickable(role = Role.Button, onClickLabel = label) { menu = true }.semantics { contentDescription = label },
            contentAlignment = Alignment.Center) {
            Icon(painterResource(LpIcons.expand), null, tint = LP.textDim, modifier = Modifier.size(20.dp))
            if (menu) {
                val d = remember(state.id) { graph.library.metas().firstOrNull { it.id == state.id } }
                if (d != null) LpMenu(graph.commands.designMenu(d, open = true, rename = { naming = true }, move = { graph.actions.show(Feature.MOVE) },
                    newDesign = { graph.actions.show(Feature.NEW_DESIGN) }, export = { graph.actions.sharePage() }, pages = { graph.actions.openPages() }, openIt = {}), onDismiss = { menu = false })
            }
        }
    }
}

/** "2/3": which page is open. A tap shows them all, a long press opens this page's menu. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun PageCount(graph: AppGraph, state: SessionState) {
    if (state.pages.size < 2) return
    val idx = state.pages.indexOfFirst { it.id == state.currentPageId }
    val desc = stringResource(R.string.page_open_desc, idx + 1, state.pages.size)
    var menu by remember { mutableStateOf(false) }
    Box(
        Modifier.height(LP.target).widthIn(min = 36.dp).clip(CircleShape)
            .combinedClickable(role = Role.Button, onClickLabel = desc, onLongClick = { menu = true }) { graph.actions.openPages() }
            .semantics { contentDescription = desc }.padding(horizontal = LP.gapS),
        contentAlignment = Alignment.Center,
    ) {
        Text(stringResource(R.string.page_fmt, idx + 1, state.pages.size), color = LP.textDim, style = MaterialTheme.typography.labelLarge.merge(Tabular))
        if (menu) LpMenu(graph.commands.pageMenu(state, state.currentPageId, rename = { graph.actions.renamePage(state.currentPageId) }, export = { graph.actions.sharePage() }),
            onDismiss = { menu = false })
    }
}
