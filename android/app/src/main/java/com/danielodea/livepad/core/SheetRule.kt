package com.danielodea.livepad.core

import kotlin.math.abs
import kotlin.math.max

/** Where the panel under the page stands: only its row, the options, or the options and the sliders. */
enum class SheetAt { LOW, MIDDLE, HIGH;
    companion object { fun parse(s: String?): SheetAt = entries.firstOrNull { it.name == s } ?: MIDDLE }
}

/** The three sizes of the panel, in pixels, smallest first. Two are equal when there is nothing between them. */
data class SheetStops(val low: Float, val middle: Float, val high: Float) {
    fun of(at: SheetAt): Float = when (at) { SheetAt.LOW -> low; SheetAt.MIDDLE -> middle; SheetAt.HIGH -> high }
    fun clamp(size: Float): Float = size.coerceIn(low, high)
}

/** How the panel under the page (beside it, sideways) moves. Pure: ui/sheet/PageSheet.kt draws it. */
object SheetRule {
    /** Of the space the page and the panel share, the page always keeps this much. */
    const val PAGE_SHARE = 0.3f
    /** How far a flick carries on: the size it would have after this many seconds decides. */
    private const val CARRY_S = 0.16f
    /** A hand that rests on the glass around the end of a line is not a pull. */
    const val PALM_MS = 300L

    /**
     * [room]: the page and the panel together. [low], [middle] and [full]: what the row, the options and all of it
     * need. [minPage]: the page keeps at least this, unless even the row leaves it less.
     */
    fun stops(room: Float, low: Float, middle: Float, full: Float, minPage: Float): SheetStops {
        val most = max(low, room - max(minPage, room * PAGE_SHARE))
        val mid = middle.coerceIn(low, most)
        return SheetStops(low, mid, full.coerceIn(mid, most))
    }

    /** Where it comes to rest when let go at [size], moving at [velocity] px/s (positive = growing). */
    fun settle(stops: SheetStops, size: Float, velocity: Float): SheetAt {
        val to = stops.clamp(size + velocity * CARRY_S)
        return places(stops).minBy { abs(stops.of(it) - to) }
    }

    /** A tap on the handle: one place up, and from the top all the way down. */
    fun next(stops: SheetStops, at: SheetAt): SheetAt = up(stops, at) ?: SheetAt.LOW

    fun up(stops: SheetStops, at: SheetAt): SheetAt? = places(stops).firstOrNull { it > at && stops.of(it) > stops.of(at) }
    fun down(stops: SheetStops, at: SheetAt): SheetAt? = places(stops).lastOrNull { it < at && stops.of(it) < stops.of(at) }

    /** The places that differ. With no sliders the top one is the middle one. */
    private fun places(s: SheetStops): List<SheetAt> = SheetAt.entries.filter { at -> SheetAt.entries.none { it < at && s.of(it) == s.of(at) } }

    /** Drawing never moves the panel or presses anything on it: no finger counts while the pen is down or has just left. */
    fun takes(penDown: Boolean, sincePenMs: Long?, byPen: Boolean): Boolean =
        !penDown && (byPen || sincePenMs == null || sincePenMs >= PALM_MS)
}
