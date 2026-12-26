package com.danielodea.livepad.ui

import androidx.compose.material3.CircularProgressIndicator
import kotlinx.coroutines.delay
import android.graphics.RectF
import android.view.DragEvent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.R
import com.danielodea.livepad.core.Cover
import com.danielodea.livepad.core.Layers
import com.danielodea.livepad.core.PenButton
import com.danielodea.livepad.core.SessionReducer
import com.danielodea.livepad.data.AppSettings
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.XY
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.LpMenu
import com.danielodea.livepad.ui.kit.MenuItem
import com.danielodea.livepad.ui.local.LocalAtHome
import com.danielodea.livepad.ui.local.LocalPaired
import com.danielodea.livepad.ui.theme.LP
import kotlin.math.roundToInt

/** Where a finger rested on the page, and the picture under it. */
private data class Held(val at: IntOffset, val page: Pair<Double, Double>, val image: String?)

/** The page itself, and what belongs to a spot on it: the menu of a long press and the tick of the picture in hand. */
@Composable
fun CanvasArea(graph: AppGraph, state: SessionState?, settings: AppSettings, onZoomed: (Boolean) -> Unit, covered: () -> Cover, shape: Cover, modifier: Modifier) {
    val session = graph.session
    val picked by session.tools.collectAsState()
    val tools = picked.usable(LocalPaired.current)
    if (state == null) {
        // only the moment the phone reads its own design
        var slow by remember { mutableStateOf(false) }
        LaunchedEffect(Unit) { delay(400); slow = true }
        Box(modifier.background(LP.desk), contentAlignment = Alignment.Center) {
            if (slow) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = LP.textDim)
        }
        return
    }
    val page = state.pages.firstOrNull { it.id == state.currentPageId }
    val refUrl = page?.let { session.pictureUrl(state, it) }
    val shown = page?.let { Layers.shownUnderlay(it) }
    // The pick carries its picture for rounds this phone never held (history, another client).
    val underlayUrl = session.imageUrl(state, shown?.let { SessionReducer.findOption(state, it.optionId)?.image ?: it.image })
    val ref by rememberBitmap(graph.images, refUrl)
    val underlay by rememberBitmap(graph.images, underlayUrl)
    val held by graph.hand.held.collectAsState()
    val ink = remember(state.strokes, state.layers, state.pages, state.currentPageId) { Layers.shownInk(state, state.currentPageId) }
    val images = remember(state.images, state.currentPageId) { Layers.shownImages(state, state.currentPageId) }
    val bitmaps = rememberBitmaps(graph.images, (images + listOfNotNull(held?.image)).mapNotNull { im -> session.imageUrl(state, im.image)?.let { im.image to it } }.toMap())
    val open by graph.actions.open.collectAsState()
    val currentSession by rememberUpdatedState(session)
    val currentOnZoomed by rememberUpdatedState(onZoomed)
    val cover by rememberUpdatedState(covered)
    // frame by frame with the panel, past the composition: the page follows it, and nothing is laid out again
    LaunchedEffect(Unit) { snapshotFlow { cover() }.collect { graph.canvasView?.covered = it } }
    var menu by remember { mutableStateOf<Held?>(null) }
    val area = remember { mutableStateOf<RectF?>(null) }
    val box by area
    var size by remember { mutableStateOf(IntSize.Zero) }

    // a picture in hand stays with its page
    LaunchedEffect(state.currentPageId) { if (held != null && held?.image?.pageId != state.currentPageId) graph.hand.put() }
    BackHandler(held != null) { graph.hand.drop() }

    val model = InkCanvasView.Model(
        pageId = page?.id,
        aspect = page?.aspect ?: 0.75,
        strokes = ink.fresh,
        old = ink.old,
        images = images.map { InkCanvasView.Placed(it, bitmaps[it.image]) },
        ref = ref,
        underlay = if (underlayUrl != null) underlay else null,
        underlayOpacity = (shown?.opacity ?: 1.0).toFloat(),
        selection = page?.id?.let { SessionReducer.newestSelection(state, it) },
    )
    val config = InkCanvasView.Config(
        tool = tools.tool,
        color = tools.inkColor(LP.penColors, LP.HIGHLIGHTER_COLOR),
        width = LP.penWidth(tools.widthIndex),
        fingerDraw = settings.fingerDraw,
        // Examine needs a computer; without one the button draws
        penButton = if (settings.penButton == PenButton.EXAMINE && !(LocalPaired.current && LocalAtHome.current)) PenButton.NOTHING else settings.penButton,
        pressure = settings.pressure,
        front = open?.fullScreen != true,
    )
    // Re-run update when the theme flips, so the view redraws its desk in the new colour.
    val dark = LP.isDark
    Box(modifier.clipToBounds().onSizeChanged { size = it }) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                InkCanvasView(ctx, object : InkCanvasView.Callbacks {
                    override fun onStroke(stroke: Stroke) = currentSession.addStroke(stroke)
                    override fun onErase(ids: List<String>) = currentSession.eraseStrokes(ids)
                    override fun onLasso(polygon: List<XY>, t0: Long, t1: Long) = currentSession.addSelection(polygon, t0, t1)
                    override fun sessionTime(monoMs: Long) = graph.client.sessionTime(monoMs)
                    override fun newStrokeId() = currentSession.newStrokeId()
                    override fun onAspect(aspect: Double) { currentSession.canvasAspect = aspect }
                    override fun onZoomed(zoomed: Boolean) { currentOnZoomed(zoomed) }
                    override fun onTap(fingers: Int) { if (fingers == 2) currentSession.undo() else currentSession.redo() }
                    override fun onPen(down: Boolean) {
                        currentSession.penDown = down
                        if (!down) currentSession.lastStrokeEndMono = graph.client.mono()
                    }
                    override fun onHold(x: Float, y: Float, page: Pair<Double, Double>, image: PlacedImage?) {
                        if (image != null) graph.hand.take(image.id)
                        menu = Held(IntOffset(x.roundToInt(), y.roundToInt()), page, image?.id)
                    }
                    override fun onPicture(image: PlacedImage) = graph.hand.change(image)
                    override fun onPictureDown() = graph.hand.put()
                    override fun onPictureBox(box: RectF?) { area.value = box }
                    override fun onDropped(event: DragEvent, page: Pair<Double, Double>) = graph.incoming.drop(event, ctx, page)
                }).also { graph.canvasView = it; it.covered = Snapshot.withoutReadObservation { cover() } }
            },
            update = { v ->
                v.model = model
                v.config = config
                v.shape = shape
                v.picture = held?.let { InkCanvasView.Placed(it.image, bitmaps[it.image.image]) }
                if (v.tag != dark) { v.tag = dark; v.invalidate() }
            },
        )
        box?.takeIf { held != null }?.let { Tick(it, size, cover) { graph.hand.put() } }
        menu?.let { m ->
            Box(Modifier.offset { m.at }) {
                LpMenu(if (m.image != null) graph.commands.pictureMenu(m.image, graph.hand) else pageMenu(graph, state, m), onDismiss = { menu = null })
            }
        }
    }
}

/** The menu of an empty spot on the page. */
@Composable
private fun pageMenu(graph: AppGraph, state: SessionState, held: Held): List<MenuItem?> {
    val here = state.currentPageId
    val used = state.strokes.any { it.pageId == here } || state.images.orEmpty().any { it.pageId == here }
    return listOfNotNull(
        MenuItem(LpIcons.paste, stringResource(R.string.paste)) { graph.incoming.paste(held.page) }.takeIf { graph.incoming.canPaste() },
        MenuItem(LpIcons.addPicture, stringResource(R.string.insert_picture)) { graph.actions.show(Feature.INSERT) },
        MenuItem(LpIcons.add, stringResource(R.string.new_page)) { graph.session.addPage(here) },
    ) + if (used) listOf(null, MenuItem(LpIcons.layersClear, stringResource(R.string.feat_clear_page)) { graph.session.clearPage(here) }) else emptyList()
}

/** Puts the picture down. It sits under the box, or inside its foot where the box reaches the edge. */
@Composable
private fun Tick(box: RectF, area: IntSize, cover: () -> Cover, onClick: () -> Unit) {
    val label = stringResource(R.string.picture_place)
    Box(
        Modifier.offset {
            val side = LP.target.roundToPx()
            val gap = LP.gapL.roundToPx()
            val y = (box.bottom.roundToInt() + gap).coerceIn(0, (area.height - cover().bottom - side - gap / 2).coerceAtLeast(0))
            IntOffset((box.centerX().roundToInt() - side / 2).coerceIn(0, (area.width - side).coerceAtLeast(0)), y)
        }.size(LP.target).shadow(4.dp, CircleShape, ambientColor = LP.shadow, spotColor = LP.shadow).clip(CircleShape).background(LP.accent)
            .clickable(role = Role.Button, onClickLabel = label, onClick = onClick).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Icon(painterResource(LpIcons.check), null, tint = LP.onAccent, modifier = Modifier.size(LP.icon)) }
}
