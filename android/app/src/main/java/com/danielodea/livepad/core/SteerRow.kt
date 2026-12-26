package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Slider
import com.danielodea.livepad.protocol.Steer
import kotlin.math.abs
import kotlin.math.roundToInt

/** Round 5: what the row of sliders shows, and when. The same rules as web/src/logic/steer.ts. */
object SteerRow {
    /** Changes when a slider gets other words, or sliders come or go; not when a handle moves. */
    private fun names(s: Steer) = s.sliders.map { Triple(it.id, it.low, it.high) }

    /**
     * What to show now that [now] has arrived. While his finger is on the sliders ([busy]) the ones he sees keep
     * their names and places; only their values come through. Another page is shown at once.
     */
    fun shown(was: Steer?, now: Steer, busy: Boolean): Steer {
        if (was == null || !busy || was.pageId != now.pageId || names(was) == names(now)) return now
        return now.copy(sliders = was.sliders.map { old -> now.sliders.firstOrNull { it.id == old.id }?.copy(low = old.low, high = old.high) ?: old })
    }

    /** [replace]: the slider a new one takes the place of. Full with nothing to replace: every one is locked. */
    data class Room(val full: Boolean, val replace: String?)

    /** A full row gives up the last slider he has not touched, else the last one not locked. */
    fun room(sliders: List<Slider>): Room {
        if (sliders.size < Steers.MAX_SLIDERS) return Room(false, null)
        val free = sliders.filter { !it.locked }
        return Room(true, (free.lastOrNull { !it.touched } ?: free.lastOrNull())?.id)
    }

    /** The AI writes its words as it likes: a capital at the front, as everywhere else. */
    fun word(s: String): String = s.replaceFirstChar { it.uppercase() }

    /** The value under a finger at [x], on a track from [start] that is [length] long. */
    fun valueAt(x: Float, start: Float, length: Float): Int =
        if (length <= 0f) 0 else ((x - start) / length * 100).roundToInt().coerceIn(0, 100)

    /** The mark of where the AI read the picture; right under the handle it would only thicken it. */
    fun marked(value: Int, read: Int): Boolean = abs(value - read) >= 4
    fun marked(s: Slider): Boolean = marked(s.value, s.read)
}
