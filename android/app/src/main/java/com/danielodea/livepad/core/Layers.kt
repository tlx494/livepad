package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.InkLayer
import com.danielodea.livepad.protocol.LAYER_PICTURE
import com.danielodea.livepad.protocol.LayerDelete
import com.danielodea.livepad.protocol.LayerMerge
import com.danielodea.livepad.protocol.LayerRestore
import com.danielodea.livepad.protocol.LayerShow
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.Underlay

/** Round 5: ink layers and what shows on a page. Mirror of shared/src/layers.ts; keep the two the same. */
object Layers {
    /** The id of a page's layer [n]: the same on every side. */
    fun id(pageId: String, n: Int): String = "ly_${pageId.removePrefix("pg_")}_$n"

    /** A page's ink layers, oldest first; a page nobody picked on has one. */
    fun of(state: SessionState, pageId: String): List<InkLayer> =
        state.layers.orEmpty().filter { it.pageId == pageId }.sortedBy { it.n }
            .ifEmpty { listOf(InkLayer(id(pageId, 1), pageId, 1, 0)) }

    fun newest(state: SessionState, pageId: String): InkLayer = of(state, pageId).last()

    /** The layer a stroke is in: the one it carries, else the newest that began before its last point. */
    fun layerIdOf(layers: List<InkLayer>, stroke: Stroke): String {
        val own = stroke.layerId
        if (own != null && layers.any { it.id == own }) return own
        val t = stroke.points.lastOrNull()?.t ?: 0L
        return (layers.drop(1).lastOrNull { t > it.t0 } ?: layers.first()).id
    }

    /** The picked picture, when there is one and it is not switched off. */
    fun shownUnderlay(page: Page): Underlay? = page.underlay?.takeIf { it.hidden != true }

    /** Every layer but the newest, while the picked picture shows; with no picture showing no ink is old. */
    fun oldIds(state: SessionState, pageId: String): Set<String> {
        val page = state.pages.firstOrNull { it.id == pageId } ?: return emptySet()
        if (shownUnderlay(page) == null) return emptySet()
        return of(state, pageId).dropLast(1).mapTo(HashSet()) { it.id }
    }

    /** The page's visible ink in drawing order: [old] is drawn faint, [fresh] is what the AI gets. */
    data class Ink(val old: List<Stroke>, val fresh: List<Stroke>)

    fun shownInk(state: SessionState, pageId: String): Ink {
        val layers = of(state, pageId)
        val hidden = layers.filter { it.hidden == true }.mapTo(HashSet()) { it.id }
        val old = oldIds(state, pageId)
        val (a, b) = state.strokes.filter { it.pageId == pageId && layerIdOf(layers, it) !in hidden }.partition { layerIdOf(layers, it) in old }
        return Ink(a, b)
    }

    /** A page's visible placed pictures, bottom first. */
    fun shownImages(state: SessionState, pageId: String): List<PlacedImage> =
        state.images.orEmpty().filter { it.pageId == pageId && it.hidden != true }.sortedWith(compareBy({ it.z }, { it.t }))

    private fun own(state: SessionState, pageId: String): SessionState =
        state.copy(layers = state.layers.orEmpty().filter { it.pageId != pageId } + of(state, pageId))

    /** option.pick's `layer`: the newest layer closes, ink the picture does not hold moves into the new one. */
    fun open(state: SessionState, layer: InkLayer): SessionState {
        val layers = of(state, layer.pageId)
        if (layers.any { it.id == layer.id }) return state
        val last = layers.last()
        val closed = last.copy(t1 = maxOf(last.t0, layer.t0))
        return state.copy(
            strokes = state.strokes.map { s ->
                if (s.pageId != layer.pageId) return@map s
                val id = layerIdOf(layers, s)
                s.copy(layerId = if (id == last.id && (s.points.lastOrNull()?.t ?: 0L) > layer.t0) layer.id else id)
            },
            layers = own(state, layer.pageId).layers!!.filter { it.id != last.id } + closed + layer,
        )
    }

    fun apply(state: SessionState, op: ClientMessage): SessionState {
        val pageId = when (op) {
            is LayerShow -> op.pageId
            is LayerMerge -> op.pageId
            is LayerDelete -> op.pageId
            is LayerRestore -> op.layer.pageId
            else -> return state
        }
        if (state.pages.none { it.id == pageId }) return state
        val layers = of(state, pageId)
        return when (op) {
            is LayerShow -> {
                val ids = op.ids.toSet()
                val hidden = if (op.on) null else true
                val st = if (layers.any { it.id in ids }) own(state, pageId) else state
                st.copy(
                    layers = st.layers?.map { if (it.pageId == pageId && it.id in ids) it.copy(hidden = hidden) else it },
                    images = st.images?.map { if (it.pageId == pageId && it.id in ids) it.copy(hidden = hidden) else it },
                    pages = if (LAYER_PICTURE !in ids) st.pages
                    else st.pages.map { if (it.id == pageId) it.copy(underlay = it.underlay?.copy(hidden = hidden)) else it },
                )
            }
            is LayerMerge -> {
                val to = layers.last()
                if (op.id == to.id || layers.none { it.id == op.id }) return state
                state.copy(
                    strokes = state.strokes.map { s ->
                        if (s.pageId != pageId) return@map s
                        val id = layerIdOf(layers, s)
                        s.copy(layerId = if (id == op.id) to.id else id)
                    },
                    layers = own(state, pageId).layers!!.filter { it.id != op.id },
                )
            }
            is LayerDelete -> {
                if (layers.none { it.id == op.id }) return state
                state.copy(
                    strokes = state.strokes.filter { it.pageId != pageId || layerIdOf(layers, it) != op.id },
                    layers = if (op.id == layers.last().id) state.layers else state.layers?.filter { it.id != op.id },
                )
            }
            is LayerRestore -> {
                val ids = op.ids.toSet()
                state.copy(
                    strokes = state.strokes.map { s ->
                        if (s.pageId != pageId) s else s.copy(layerId = if (s.id in ids) op.layer.id else layerIdOf(layers, s))
                    },
                    layers = own(state, pageId).layers!!.filter { it.id != op.layer.id } + op.layer,
                )
            }
            else -> state
        }
    }
}
