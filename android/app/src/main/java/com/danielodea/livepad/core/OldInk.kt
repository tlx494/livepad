package com.danielodea.livepad.core

/**
 * How old ink looks (decision 12): it fades slowly between two strengths, holds low while the pen is down and
 * for a second after, and stops when the app is not in front. The numbers are those of shared/src/look.ts.
 */
object OldInk {
    const val LOW = 0.2f
    const val HIGH = 0.55f
    /** One breath, low to high and back. */
    const val BREATH_MS = 3000L
    /** Its strength where nothing moves: with animations switched off, in small pictures and exports. */
    const val STILL = 0.35f
    const val HOLD_AFTER_MS = 1000L

    enum class Mode { OFF, STILL, HOLD, BREATHE }

    fun mode(any: Boolean, animations: Boolean, penDown: Boolean, sincePenMs: Long, front: Boolean): Mode = when {
        !any -> Mode.OFF
        !animations -> Mode.STILL
        penDown || sincePenMs < HOLD_AFTER_MS || !front -> Mode.HOLD
        else -> Mode.BREATHE
    }
}
