package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.SessionState

/** "Clear page": every live stroke on the page, erased as one op (one undo step). */
object ClearPage {
    fun strokeIds(state: SessionState, pageId: String): List<String> = state.strokes.filter { it.pageId == pageId }.map { it.id }

    /** Round 5: the page's placed pictures; they go in `StrokeErase.images`. */
    fun imageIds(state: SessionState, pageId: String): List<String> = state.images.orEmpty().filter { it.pageId == pageId }.map { it.id }
}

/** Cache key for a page thumbnail: changes when that page's strokes, underlay or reference change. */
object PageThumbKey {
    fun of(state: SessionState, pageId: String): String {
        val page = state.pages.firstOrNull { it.id == pageId }
        val ids = state.strokes.filter { it.pageId == pageId }.joinToString(",") { it.id }
        val raw = "$ids|${page?.underlay?.optionId}|${page?.underlay?.opacity}|${page?.refImage}"
        val images = Layers.shownImages(state, pageId).joinToString(",") { "${it.id}:${it.x}:${it.y}:${it.w}:${it.h}:${it.rot}" }
        val hidden = Layers.of(state, pageId).joinToString(",") { "${it.id}:${it.hidden}" } + page?.underlay?.hidden
        return Integer.toHexString("$raw|$images|$hidden".hashCode())
    }
}
