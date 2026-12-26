package com.danielodea.livepad.core

import android.view.MotionEvent
import kotlin.math.hypot
import kotlin.math.pow

/**
 * Two fingers tapped together undo, three redo. Anything that moved the page is no tap: one finger beyond the slop
 * at any moment spoils the whole touch, also when it comes back.
 */
class FingerTaps(private val slopPx: Float) {
    private val from = HashMap<Int, Pair<Float, Float>>()
    private var startedAt = 0L
    private var spoilt = false
    private var over = true

    /** A finger landed. The first one after everything was lifted begins a new touch. */
    fun down(t: Long, id: Int, x: Float, y: Float) {
        if (over) { from.clear(); startedAt = t; spoilt = false; over = false }
        from[id] = x to y
    }

    fun move(id: Int, x: Float, y: Float) {
        val (x0, y0) = from[id] ?: return
        if (hypot(x - x0, y - y0) > slopPx) spoilt = true
    }

    /** The pen is in this touch, or something was drawn with it. */
    fun spoil() { spoilt = true }

    /** The last finger left: how many tapped, 2 or 3, or null when it was no tap. */
    fun up(t: Long): Int? {
        over = true
        return from.size.takeIf { !spoilt && it in 2..3 && t - startedAt <= TAP_MS }
    }

    private companion object {
        const val TAP_MS = 400L
    }
}

/**
 * While the button of the S Pen is held, Samsung's Android sends touches under numbers of its own
 * (211 to 214; Chromium's SPenSupport handles the same four). Views that know only Android's miss them.
 */
object SPen {
    /** Android's action for one of Samsung's, or null when [action] is an ordinary one. */
    fun action(action: Int): Int? = when (action) {
        211 -> MotionEvent.ACTION_DOWN
        212 -> MotionEvent.ACTION_UP
        213 -> MotionEvent.ACTION_MOVE
        214 -> MotionEvent.ACTION_CANCEL
        else -> null
    }
}

/** What the button on the pen does while it is held. */
enum class PenButton { ERASE, EXAMINE, NOTHING }

/** How hard he presses for a full line. */
enum class Pressure(private val power: Float) {
    LIGHT(0.6f), NORMAL(1f), FIRM(1.7f);

    fun of(p: Float): Float = if (this == NORMAL) p else p.coerceIn(0f, 1f).pow(power)
}
