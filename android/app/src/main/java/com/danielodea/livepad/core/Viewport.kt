package com.danielodea.livepad.core

import kotlin.math.min

/** What lies over the edges of the page's view, px: the panel under it, or beside it. */
data class Cover(val left: Int = 0, val right: Int = 0, val bottom: Int = 0) {
    /** The shape of what is left of a [w] x [h] view: a new page is made to fill it. */
    fun aspect(w: Int, h: Int): Double? = ((w - left - right).toDouble() / (h - bottom)).takeIf { w > left + right && h > bottom }
}

/**
 * Page-to-screen transform: screen = page * scale + t. Page width is 1000 units,
 * height = 1000 / aspect (docs/protocol.md, Units).
 */
data class Viewport(val scale: Double, val tx: Double, val ty: Double) {
    fun pageToScreen(x: Double, y: Double) = Pair(x * scale + tx, y * scale + ty)
    fun screenToPage(x: Double, y: Double) = Pair((x - tx) / scale, (y - ty) / scale)
    fun screenLenToPage(len: Double) = len / scale
    fun pageLenToScreen(len: Double) = len * scale

    fun panBy(dx: Double, dy: Double) = copy(tx = tx + dx, ty = ty + dy)

    /** Zoom about a screen point; [base] is the fitted scale the clamp is relative to. */
    fun zoomAbout(focusX: Double, focusY: Double, factor: Double, base: Double = scale): Viewport {
        val newScale = (scale * factor).coerceIn(base * MIN_SCALE_FACTOR, base * MAX_SCALE_FACTOR)
        val f = newScale / scale
        return Viewport(newScale, focusX - (focusX - tx) * f, focusY - (focusY - ty) * f)
    }

    companion object {
        const val PAGE_WIDTH = 1000.0
        const val MIN_SCALE_FACTOR = 0.5
        const val MAX_SCALE_FACTOR = 8.0

        fun pageHeight(aspect: Double) = PAGE_WIDTH / aspect

        /** The page in the middle of what the panel leaves of the view. */
        fun fit(viewW: Float, viewH: Float, aspect: Double, margin: Float, cover: Cover): Viewport {
            val v = fit((viewW - cover.left - cover.right).coerceAtLeast(1f), (viewH - cover.bottom).coerceAtLeast(1f), aspect, margin)
            return v.panBy(cover.left.toDouble(), 0.0)
        }

        fun fit(viewW: Float, viewH: Float, aspect: Double, margin: Float): Viewport {
            val h = pageHeight(aspect)
            val availW = (viewW - 2 * margin).coerceAtLeast(1f)
            val availH = (viewH - 2 * margin).coerceAtLeast(1f)
            val s = min(availW / PAGE_WIDTH, availH / h)
            return Viewport(s, (viewW - PAGE_WIDTH * s) / 2.0, (viewH - h * s) / 2.0)
        }
    }
}
