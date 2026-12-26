package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.InkLayer
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke

/** The page's layers as the Layers list and "Clear old ink" see them. The rules of web/src/logic/layers.ts. */
object LayerList {
    sealed interface Row {
        val id: String
        val hidden: Boolean

        data class Ink(val layer: InkLayer, val strokes: List<Stroke>, val newest: Boolean) : Row {
            override val id get() = layer.id
            override val hidden get() = layer.hidden == true
        }

        data class Image(val image: PlacedImage) : Row {
            override val id get() = image.id
            override val hidden get() = image.hidden == true
        }

        /** The picked option. */
        data class Picked(val optionId: String, val opacity: Double, override val hidden: Boolean) : Row {
            override val id get() = com.danielodea.livepad.protocol.LAYER_PICTURE
        }
    }

    /** Newest on top, in the order they are drawn; an older layer with nothing in it is left out. */
    fun rows(s: SessionState, pageId: String): List<Row> {
        val layers = Layers.of(s, pageId)
        val by = s.strokes.filter { it.pageId == pageId }.groupBy { Layers.layerIdOf(layers, it) }
        val out = ArrayList<Row>()
        for (l in layers.asReversed()) {
            val newest = l === layers.last()
            val strokes = by[l.id].orEmpty()
            if (newest || strokes.isNotEmpty()) out += Row.Ink(l, strokes, newest)
        }
        s.images.orEmpty().filter { it.pageId == pageId }.sortedWith(compareByDescending<PlacedImage> { it.z }.thenByDescending { it.t }).forEach { out += Row.Image(it) }
        s.pages.firstOrNull { it.id == pageId }?.underlay?.let { out += Row.Picked(it.optionId, it.opacity, it.hidden == true) }
        return out
    }

    data class Switch(val ids: List<String>, val on: Boolean)

    /** What "Clear old ink" would do now: hide what shows, or bring back what is hidden; null when there is none. */
    fun oldInk(s: SessionState, pageId: String): Switch? {
        val old = rows(s, pageId).filterIsInstance<Row.Ink>().filter { !it.newest }
        val faint = Layers.oldIds(s, pageId)
        val showing = old.filter { !it.hidden && it.id in faint }.map { it.id }
        if (showing.isNotEmpty()) return Switch(showing, false)
        val hidden = old.filter { it.hidden }.map { it.id }
        return if (hidden.isEmpty()) null else Switch(hidden, true)
    }
}
