package com.danielodea.livepad.ui.gallery

import android.text.format.DateFormat
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.DesignMeta
import com.danielodea.livepad.core.Gallery
import com.danielodea.livepad.ui.kit.LpIconButton
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.LpMenu
import com.danielodea.livepad.ui.kit.NameField
import com.danielodea.livepad.ui.kit.SheetFrame
import com.danielodea.livepad.ui.rememberBitmap
import com.danielodea.livepad.ui.share.ConfirmDialog
import com.danielodea.livepad.ui.share.NewDesignSheet
import com.danielodea.livepad.ui.share.SaidBar
import com.danielodea.livepad.ui.share.SyncIcon
import com.danielodea.livepad.ui.share.Thumb
import com.danielodea.livepad.ui.theme.LP
import java.text.SimpleDateFormat
import java.util.Date

/** Every design on this phone, computer or not: open, start, find, name, move, copy and delete. */
@Composable
fun GalleryScreen(graph: AppGraph, onClose: () -> Unit) {
    val items by graph.library.items.collectAsState()
    val state by graph.session.state.collectAsState()
    val all = items.orEmpty()
    var search by rememberSaveable { mutableStateOf<String?>(null) }
    var selected by rememberSaveable { mutableStateOf<List<String>?>(null) }
    var trash by rememberSaveable { mutableStateOf(graph.actions.trash) }
    var creating by rememberSaveable { mutableStateOf(false) }
    var moving by rememberSaveable { mutableStateOf<List<String>?>(null) }

    LaunchedEffect(Unit) { graph.session.saveNow(); graph.session.syncSoon() }
    LaunchedEffect(all) { graph.thumbs.refresh() }

    val back = {
        when {
            selected != null -> selected = null
            trash -> trash = false
            search != null -> search = null
            else -> onClose()
        }
    }
    BackHandler(onBack = back)

    Box(Modifier.fillMaxSize().background(LP.surface).safeDrawingPadding()) {
        Column(Modifier.fillMaxSize()) {
            Row(Modifier.fillMaxWidth().height(LP.topBarHeight).padding(horizontal = LP.gapXs), verticalAlignment = Alignment.CenterVertically) {
                val picked = selected
                when {
                    picked != null -> {
                        LpIconButton(LpIcons.close, stringResource(R.string.gallery_done), onClick = back)
                        Text(stringResource(R.string.gallery_selected_fmt, picked.size), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f).padding(start = LP.gapXs))
                        LpIconButton(LpIcons.folder, stringResource(R.string.move_to_project), enabled = picked.isNotEmpty()) { moving = picked }
                        LpIconButton(LpIcons.trash, stringResource(R.string.feat_delete), enabled = picked.isNotEmpty()) { graph.commands.delete(picked); selected = null }
                    }
                    search != null -> {
                        LpIconButton(LpIcons.back, stringResource(R.string.feat_back), onClick = back)
                        SearchField(search.orEmpty(), Modifier.weight(1f)) { search = it }
                        if (!search.isNullOrEmpty()) LpIconButton(LpIcons.close, stringResource(R.string.gallery_search_clear)) { search = "" }
                    }
                    else -> {
                        LpIconButton(LpIcons.back, stringResource(R.string.feat_back), onClick = back)
                        Text(stringResource(if (trash) R.string.gallery_trash else R.string.feat_gallery), style = MaterialTheme.typography.titleMedium,
                            modifier = Modifier.weight(1f).padding(start = LP.gapXs))
                        if (!trash) {
                            SyncIcon(graph)
                            if (all.any { it.deletedAt == null }) {
                                LpIconButton(LpIcons.search, stringResource(R.string.gallery_search)) { search = "" }
                                TextButton(onClick = { selected = emptyList() }) { Text(stringResource(R.string.gallery_select), color = LP.text, style = MaterialTheme.typography.labelLarge) }
                            }
                        }
                    }
                }
            }
            HorizontalDivider(color = LP.line)
            if (items != null) {
                if (trash) TrashGrid(graph, Gallery.trash(all))
                else Designs(graph, all, state?.id, search.orEmpty(), selected,
                    onSelect = { id -> selected = selected.orEmpty().let { if (id in it) it - id else it + id } },
                    onOpen = { id -> graph.commands.open(id, onClose) },
                    onMove = { moving = listOf(it) },
                    onTrash = { trash = true; search = null })
            }
        }
        if (!trash && selected == null && search == null) NewButton(Modifier.align(Alignment.BottomEnd).padding(LP.gapL)) { creating = true }
        SaidBar(graph, Modifier.align(Alignment.BottomStart).padding(LP.gapL))
    }

    if (creating) NewDesignSheet(graph, onClose = { creating = false }, onMade = { creating = false; onClose() })
    moving?.let { ids -> MoveSheet(graph, ids, all, onClose = { moving = null; selected = null }) }
}

/** Round, bottom right: the one filled accent in the gallery. */
@Composable
private fun NewButton(modifier: Modifier, onClick: () -> Unit) {
    val label = stringResource(R.string.new_design)
    Box(
        modifier.shadow(6.dp, CircleShape, ambientColor = LP.shadow, spotColor = LP.shadow).size(LP.micSize).clip(CircleShape).background(LP.accent)
            .clickable(role = Role.Button, onClickLabel = label, onClick = onClick).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Icon(painterResource(LpIcons.add), null, tint = LP.onAccent, modifier = Modifier.size(LP.icon)) }
}

@Composable
private fun SearchField(value: String, modifier: Modifier, onChange: (String) -> Unit) {
    val focus = remember { FocusRequester() }
    val label = stringResource(R.string.gallery_search)
    LaunchedEffect(Unit) { focus.requestFocus() }
    BasicTextField(value, onChange, singleLine = true, textStyle = MaterialTheme.typography.bodyLarge, cursorBrush = SolidColor(LP.accent),
        modifier = modifier.padding(horizontal = LP.gapXs).focusRequester(focus).semantics { contentDescription = label }) { inner ->
        Box(contentAlignment = Alignment.CenterStart) {
            if (value.isEmpty()) Text(label, color = LP.textDim, style = MaterialTheme.typography.bodyLarge)
            inner()
        }
    }
}

private val GRID = GridCells.Adaptive(160.dp)

@Composable
private fun Grid(content: androidx.compose.foundation.lazy.grid.LazyGridScope.() -> Unit) = LazyVerticalGrid(
    columns = GRID,
    // the last row can be scrolled clear of the round button
    contentPadding = PaddingValues(start = LP.gapL, end = LP.gapL, top = LP.gapL, bottom = 88.dp),
    horizontalArrangement = Arrangement.spacedBy(LP.gapL),
    verticalArrangement = Arrangement.spacedBy(LP.gapL),
    modifier = Modifier.fillMaxSize(), content = content,
)

@Composable
private fun Designs(graph: AppGraph, all: List<DesignMeta>, openId: String?, search: String, selected: List<String>?,
                    onSelect: (String) -> Unit, onOpen: (String) -> Unit, onMove: (String) -> Unit, onTrash: () -> Unit) {
    val groups = remember(all, search) { Gallery.groups(all, search) }
    val homes = remember(all) { Gallery.showsHomes(all) }
    val trashed = remember(all) { all.count { it.deletedAt != null } }
    val headings = groups.any { it.project != null }
    val date = rememberDay()
    Grid {
        if (groups.isEmpty()) item(span = { GridItemSpan(maxLineSpan) }) {
            Text(stringResource(if (search.isBlank()) R.string.gallery_empty else R.string.gallery_no_match), color = LP.textDim, style = MaterialTheme.typography.bodyLarge)
        }
        for (g in groups) {
            if (headings) item(span = { GridItemSpan(maxLineSpan) }, key = "h:" + g.project, contentType = "heading") {
                Text(g.project ?: stringResource(R.string.gallery_no_project), style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(top = LP.gapS))
            }
            items(g.designs, key = { it.id }, contentType = { "design" }) { d ->
                DesignCard(graph, d, open = d.id == openId, ticked = selected?.let { d.id in it }, place = if (homes) graph.commands.nameOf(d.home) else null, day = date,
                    onSelect = { onSelect(d.id) }, onOpen = { onOpen(d.id) }, onMove = { onMove(d.id) })
            }
        }
        if (trashed > 0 && search.isBlank() && selected == null) item(span = { GridItemSpan(maxLineSpan) }, key = "trash") {
            Box { TextButton(onClick = onTrash, contentPadding = PaddingValues(0.dp)) { Text(stringResource(R.string.gallery_trash_fmt, trashed), color = LP.textDim, style = MaterialTheme.typography.labelLarge) } }
        }
    }
}

/** "15 Dec", and the year when it is not this one. */
@Composable
private fun rememberDay(): (Long) -> String {
    val locale = LocalConfiguration.current.locales[0]
    return remember(locale) {
        val near = SimpleDateFormat(DateFormat.getBestDateTimePattern(locale, "dMMM"), locale)
        val far = SimpleDateFormat(DateFormat.getBestDateTimePattern(locale, "dMMMyyyy"), locale)
        val year = SimpleDateFormat("yyyy", locale)
        val now = year.format(Date());
        { t -> Date(t).let { if (year.format(it) == now) near.format(it) else far.format(it) } }
    }
}

@Composable
private fun DesignThumb(graph: AppGraph, d: DesignMeta, marked: Boolean, ticked: Boolean? = null) {
    val drawn by graph.library.thumbs.collectAsState()
    val bmp by rememberBitmap(graph.images, "file://${graph.store.thumb(d.id).path}?v=${drawn[d.id] ?: 0}")
    Box {
        Thumb(bmp, marked = marked || ticked == true, modifier = Modifier.fillMaxWidth().aspectRatio(4f / 3f), label = d.title)
        if (ticked != null) Box(
            Modifier.align(Alignment.TopEnd).padding(LP.gapS).size(24.dp).clip(CircleShape).background(if (ticked) LP.accent else LP.paper)
                .border(1.5.dp, if (ticked) LP.accent else LP.textDim, CircleShape),
            contentAlignment = Alignment.Center,
        ) { if (ticked) Icon(painterResource(LpIcons.check), null, tint = LP.onAccent, modifier = Modifier.size(16.dp)) }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DesignCard(graph: AppGraph, d: DesignMeta, open: Boolean, ticked: Boolean?, place: String?, day: (Long) -> String,
                       onSelect: () -> Unit, onOpen: () -> Unit, onMove: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    var naming by remember { mutableStateOf(false) }
    val renameWord = stringResource(R.string.feat_rename)
    val pages = if (d.pageCount > 1) pluralStringResource(R.plurals.gallery_pages, d.pageCount, d.pageCount) else null
    Column(Modifier.fillMaxWidth()) {
        Box(Modifier.clip(RoundedCornerShape(LP.corner)).combinedClickable(role = Role.Button, onLongClick = { if (ticked == null) menu = true }) { if (ticked != null) onSelect() else onOpen() }) {
            DesignThumb(graph, d, marked = open && ticked == null, ticked = ticked)
        }
        Row(Modifier.height(LP.target), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                if (naming) NameField(d.title, MaterialTheme.typography.labelLarge, Modifier.fillMaxWidth()) { name -> naming = false; name?.let { graph.commands.rename(d.id, it) } }
                else Text(d.title, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.fillMaxWidth().then(if (ticked == null) Modifier.clickable(onClickLabel = renameWord) { naming = true } else Modifier.clickable(onClick = onSelect)))
                Text(listOfNotNull(day(d.changedAt), pages, place).joinToString(" · "), style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (ticked == null) Box {
                LpIconButton(LpIcons.more, stringResource(R.string.gallery_menu_fmt, d.title), tint = LP.textDim) { menu = true }
                if (menu) LpMenu(graph.commands.designMenu(d, open, rename = { naming = true }, move = onMove, newDesign = {}, export = {}, pages = {}, openIt = onOpen).let { l ->
                    // what belongs to the page on screen is in the canvas's own menu
                    if (open) l.filter { it == null || it.icon != LpIcons.newDesign && it.icon != LpIcons.page && it.icon != LpIcons.download } else l
                }, onDismiss = { menu = false })
            }
        }
    }
}

@Composable
private fun TrashGrid(graph: AppGraph, list: List<DesignMeta>) {
    var forever by remember { mutableStateOf<DesignMeta?>(null) }
    Grid {
        if (list.isEmpty()) item(span = { GridItemSpan(maxLineSpan) }) { Text(stringResource(R.string.trash_empty), color = LP.textDim, style = MaterialTheme.typography.bodyLarge) }
        items(list, key = { it.id }) { d ->
            var menu by remember { mutableStateOf(false) }
            Column(Modifier.fillMaxWidth()) {
                Box(Modifier.clip(RoundedCornerShape(LP.corner)).clickable(onClickLabel = stringResource(R.string.gallery_menu_fmt, d.title)) { menu = true }) {
                    DesignThumb(graph, d, marked = false)
                    if (menu) LpMenu(listOf(
                        com.danielodea.livepad.ui.kit.MenuItem(LpIcons.restore, stringResource(R.string.restore)) { graph.commands.restore(d.id) }, null,
                        com.danielodea.livepad.ui.kit.MenuItem(LpIcons.trash, stringResource(R.string.delete_for_good), danger = true) { forever = d },
                    ), onDismiss = { menu = false })
                }
                Row(Modifier.height(LP.target), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(d.title, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        val days = graph.commands.daysLeft(d)
                        Text(pluralStringResource(R.plurals.trash_days, days, days), style = MaterialTheme.typography.bodySmall)
                    }
                    LpIconButton(LpIcons.restore, stringResource(R.string.restore), tint = LP.textDim) { graph.commands.restore(d.id) }
                }
            }
        }
    }
    forever?.let { d ->
        ConfirmDialog(stringResource(R.string.delete_for_good), stringResource(R.string.forever_body_fmt, d.title), stringResource(R.string.feat_delete),
            onConfirm = { graph.commands.forget(d.id) }, onDismiss = { forever = null })
    }
}

/** The projects there are, none, or a new one typed in. */
@Composable
fun MoveSheet(graph: AppGraph, ids: List<String>, all: List<DesignMeta>, onClose: () -> Unit) {
    // ticked only when all of them are in the same place
    val own = all.filter { it.id in ids }.map { it.project.orEmpty() }.distinct().singleOrNull()
    fun go(project: String) { onClose(); graph.commands.move(ids, project) }
    SheetFrame(stringResource(R.string.move_to_project), onClose) {
        val rows = Gallery.projects(all).map { it to it } + ("" to stringResource(R.string.gallery_no_project))
        for ((value, label) in rows) {
            val here = value == own
            Row(Modifier.fillMaxWidth().height(LP.target).clickable(role = Role.RadioButton) { if (here) onClose() else go(value) }.padding(horizontal = LP.gapL),
                verticalAlignment = Alignment.CenterVertically) {
                Text(label, style = MaterialTheme.typography.bodyLarge, color = if (here) LP.accent else LP.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                if (here) Icon(painterResource(LpIcons.check), null, tint = LP.accent, modifier = Modifier.size(20.dp))
            }
        }
        NewProject { go(it) }
        Spacer(Modifier.height(LP.gapL))
    }
}

@Composable
private fun NewProject(onMade: (String) -> Unit) {
    var name by remember { mutableStateOf("") }
    androidx.compose.material3.OutlinedTextField(name, { name = it }, singleLine = true, shape = RoundedCornerShape(LP.corner),
        placeholder = { Text(stringResource(R.string.new_project), color = LP.textDim) },
        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
            capitalization = androidx.compose.ui.text.input.KeyboardCapitalization.Sentences, imeAction = androidx.compose.ui.text.input.ImeAction.Done),
        keyboardActions = androidx.compose.foundation.text.KeyboardActions(onDone = { if (name.isNotBlank()) onMade(name) }),
        modifier = Modifier.fillMaxWidth().padding(horizontal = LP.gapL, vertical = LP.gapS))
}
