package com.danielodea.livepad.core

enum class Edge(val vertical: Boolean) { TOP(false), BOTTOM(false), LEFT(true), RIGHT(true) }

data class StripPrefs(val portrait: Edge = Edge.BOTTOM, val landscape: Edge = Edge.RIGHT)

/** Where the options strip goes: top/bottom in portrait, left/right in landscape. */
object StripLayout {
    fun edge(widthPx: Int, heightPx: Int, prefs: StripPrefs): Edge {
        val landscape = widthPx > heightPx
        return if (landscape) {
            if (prefs.landscape.vertical) prefs.landscape else Edge.RIGHT
        } else {
            if (!prefs.portrait.vertical) prefs.portrait else Edge.BOTTOM
        }
    }

    /** Thumbnail side so [count] thumbs fit along [lengthPx] with gaps, capped at [max]. */
    fun thumbSize(lengthPx: Int, count: Int, gap: Int, max: Int): Int {
        if (count <= 0) return max
        val fit = (lengthPx - gap * (count + 1)) / count
        return fit.coerceIn(1, max)
    }
}
