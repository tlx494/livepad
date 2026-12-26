package com.danielodea.livepad.ui

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.input.pointer.pointerInput
import com.danielodea.livepad.diag.Diag
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.LpMenu
import com.danielodea.livepad.ui.kit.MenuItem
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.res.stringResource
import com.danielodea.livepad.core.PairLink
import com.danielodea.livepad.ui.local.LocalPaired
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.data.AppSettings
import com.danielodea.livepad.ui.gallery.GalleryScreen
import com.danielodea.livepad.ui.history.HistorySheet
import com.danielodea.livepad.ui.pages.PagesSheet
import com.danielodea.livepad.ui.settings.SettingsScreen
import com.danielodea.livepad.ui.gallery.MoveSheet
import com.danielodea.livepad.ui.share.InsertSheet
import com.danielodea.livepad.ui.share.NewDesignSheet
import com.danielodea.livepad.ui.share.SharedSheet
import com.danielodea.livepad.ui.share.ShareSheet
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.StateFlow

/** What the canvas chrome can ask for. Builder C implements it; builder N's screens call it. */
interface CanvasActions {
    fun openGallery(); fun openPages(); fun openHistory(); fun openSettings()
    fun sharePage(); fun importImage()
    fun setUnderlayOpacity(opacity: Float)   // 0..1 for the current page's underlay
}

/** The feature surfaces [FeatureHost] can show over the canvas. */
enum class Feature(val fullScreen: Boolean) {
    GALLERY(true), PAGES(false), HISTORY(false), SETTINGS(true), SHARE(false), INSERT(false), NEW_DESIGN(false), MOVE(false),
    /** Round 2 (P): pairing, reachable at any time. */
    PAIR(true),
}

/** The app's [CanvasActions]: each open* call names the surface [FeatureHost] shows. */
class FeatureActions(private val graph: AppGraph) : CanvasActions {
    private val _open = MutableStateFlow<Feature?>(null)
    val open: StateFlow<Feature?> = _open

    fun close() { _open.value = null }
    /** When the last one was asked for, for the log. */
    var askedAt = 0L
        private set
    fun show(f: Feature) { askedAt = android.os.SystemClock.uptimeMillis(); graph.hand.put(); _open.value = f }

    // history lives on the computer; unpaired, the control that calls these says so (ui/local/NeedsComputer.kt)
    override fun openGallery() { trash = false; show(Feature.GALLERY) }
    /** The gallery at its trash, from Settings. */
    fun openTrash() { trash = true; show(Feature.GALLERY) }
    var trash = false
        private set
    override fun openPages() { naming = null; show(Feature.PAGES) }

    /** The page whose name is open for typing when the pages come up. */
    var naming: String? = null
        private set
    fun renamePage(id: String) { naming = id; show(Feature.PAGES) }
    override fun openHistory() { if (graph.session.requireComputer()) show(Feature.HISTORY) }
    fun openPairing(link: PairLink? = null) { pairLink.value = link; show(Feature.PAIR) }
    /** A pairing link opened outside LivePad, until he has answered for it (PairingScreen). */
    val pairLink = MutableStateFlow<PairLink?>(null)
    override fun openSettings() = show(Feature.SETTINGS)
    override fun sharePage() = show(Feature.SHARE)
    override fun importImage() = show(Feature.INSERT)
    override fun setUnderlayOpacity(opacity: Float) = graph.session.setUnderlayOpacity(opacity)
}

/** The "more" button and its menu: one entry per action. */
@Composable
fun FeatureMenu(graph: AppGraph) {
    var expanded by remember { mutableStateOf(false) }
    val a = graph.actions
    val paired = LocalPaired.current
    val more = stringResource(R.string.feat_more)
    Box(Modifier.semantics(mergeDescendants = true) { contentDescription = more }) {
        ToolChip("⋯", selected = false) { expanded = true }
        LpMenu(listOfNotNull(
            MenuItem(LpIcons.scan, stringResource(R.string.feat_pair)) { a.openPairing() }.takeIf { !paired },
            MenuItem(LpIcons.history, stringResource(R.string.feat_history)) { a.openHistory() }.takeIf { paired },
            MenuItem(LpIcons.settings, stringResource(R.string.feat_settings)) { a.openSettings() },
        ), { expanded = false }, expanded)
    }
}

/** Hosts the feature sheets, dialogs and full screens over the canvas, and stay-awake. */
@Composable
fun FeatureHost(graph: AppGraph, settings: AppSettings) {
    val open by graph.actions.open.collectAsState()
    val close = { graph.actions.close() }

    // The screen stays on while the canvas is in front (sheets over it count), not on full screens.
    val view = LocalView.current
    val awake = open?.fullScreen != true && settings.keepOn
    DisposableEffect(awake) {
        view.keepScreenOn = awake
        onDispose { view.keepScreenOn = false }
    }

    when (open) {
        Feature.GALLERY -> FullScreen(graph) { GalleryScreen(graph, close) }
        Feature.SETTINGS -> FullScreen(graph) { BackHandler(onBack = close); SettingsScreen(graph, settings, close) }
        Feature.PAGES -> PagesSheet(graph, graph.actions.naming, close)
        Feature.HISTORY -> HistorySheet(graph, close)
        Feature.SHARE -> ShareSheet(graph, close)
        Feature.INSERT -> InsertSheet(graph, close)
        Feature.NEW_DESIGN -> NewDesignSheet(graph, close, onMade = close)
        Feature.MOVE -> graph.session.id?.let { id -> MoveSheet(graph, listOf(id), graph.library.items.collectAsState().value.orEmpty(), close) }
        Feature.PAIR -> FullScreen(graph) { BackHandler(onBack = close); PairingScreen(graph, close) }
        null -> Unit
    }

    // a picture from another app's Share
    val shared by graph.incoming.shared.collectAsState()
    if (shared.isNotEmpty()) SharedSheet(graph, shared, onDone = close)

    // another computer: what becomes of the designs that live on this phone
    val question by graph.syncer.question.collectAsState()
    question?.let { q -> CopyOverDialog(graph, q) }
}

/** A screen over the whole canvas: a tap on an empty part of it stops here. */
@Composable
private fun FullScreen(graph: AppGraph, content: @Composable () -> Unit) {
    val first = remember { booleanArrayOf(true) }
    Box(Modifier.fillMaxSize().pointerInput(Unit) {}.drawWithContent {
        drawContent()
        if (first[0]) { first[0] = false; Diag.log("screen_ms", "${graph.actions.open.value} ${android.os.SystemClock.uptimeMillis() - graph.actions.askedAt}") }
    }) { content() }
}

/** Asked once for each computer after the first. */
@Composable
private fun CopyOverDialog(graph: AppGraph, q: com.danielodea.livepad.net.Syncer.Question) {
    val answer = { copy: Boolean ->
        graph.scope.launch { withContext(Dispatchers.IO) { graph.syncer.answer(copy) }; graph.session.rejoin() }
        Unit
    }
    com.danielodea.livepad.ui.kit.ConfirmDialog(
        title = androidx.compose.ui.res.pluralStringResource(R.plurals.copy_over, q.ids.size, q.ids.size, graph.commands.nameOf(q.computer)),
        body = null, confirm = stringResource(R.string.copy_over_yes), dismiss = stringResource(R.string.copy_over_no),
        onConfirm = { answer(true) }, onDismiss = { if (graph.syncer.question.value != null) answer(false) },
    )
}
