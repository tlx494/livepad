package com.danielodea.livepad.core

/**
 * Who writes and who moves the page: a thumb dragged around should write, not move the page.
 * One finger or the pen uses the tool; two fingers move and zoom the page. A finger
 * that lands while the pen is near is a palm and does nothing.
 */
object TouchRule {
    enum class Act { TOOL, PAN, IGNORE }

    /** A finger this soon after the pen touched or hovered is a palm. */
    const val PALM_MS = 700L

    /** [msSincePen]: time since the pen last touched or hovered, null when it has not been seen. */
    fun down(pen: Boolean, fingerDraws: Boolean, msSincePen: Long?): Act = when {
        pen -> Act.TOOL
        !fingerDraws -> Act.PAN
        msSincePen != null && msSincePen < PALM_MS -> Act.IGNORE
        else -> Act.TOOL
    }

    /**
     * A second finger while one finger is drawing: true turns the gesture into pan and zoom (the first
     * finger has hardly moved, so it was the start of a pinch), false keeps the line and ignores the finger.
     */
    fun secondFingerPans(movedPx: Float, slopPx: Float): Boolean = movedPx <= slopPx

    /**
     * Android took the touch away mid-line: true keeps the line as far as it got. A finger's cancel is a palm or
     * a system swipe and leaves no mark, unless it came from turning the phone.
     */
    fun keepOnCancel(pen: Boolean, turned: Boolean): Boolean = pen || turned
}
