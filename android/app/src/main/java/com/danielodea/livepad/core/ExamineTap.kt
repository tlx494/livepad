package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Selection
import com.danielodea.livepad.protocol.XY
import kotlin.math.max

/** With Examine, a tap (not a lasso) outside the newest selection drops that selection (`selection.remove`). */
object ExamineTap {
    /** Largest extent, in page units, that still counts as a tap. */
    const val TAP_PAGE_UNITS = 12.0

    fun selectionToRemove(points: List<XY>, selection: Selection?, tapSize: Double = TAP_PAGE_UNITS): String? {
        if (selection == null || points.isEmpty()) return null
        val w = points.maxOf { it.x } - points.minOf { it.x }
        val h = points.maxOf { it.y } - points.minOf { it.y }
        if (max(w, h) > tapSize) return null
        val p = points.last()
        return if (Lasso.contains(selection.polygon, p.x, p.y)) null else selection.id
    }
}
