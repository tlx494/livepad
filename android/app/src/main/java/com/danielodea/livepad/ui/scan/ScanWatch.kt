package com.danielodea.livepad.ui.scan

import com.danielodea.livepad.core.PairLink
import com.danielodea.livepad.core.Pairing

/** What the scanner says under its frame, from what the camera has seen so far. Times in ms. */
class ScanWatch(private val openedAt: Long) {
    enum class Line { LOOKING, WHERE, FOREIGN, FOUND }

    private var foreignAt: Long? = null
    private var found = false

    /** One picture's codes; a blank text is a code seen but not read yet. The first LivePad code ends the search; any other is named and the search goes on. */
    fun seen(texts: List<String>, now: Long): PairLink? {
        if (found) return null
        val pairing = texts.firstNotNullOfOrNull(Pairing::scanned)
        if (pairing != null) found = true else if (texts.any { it.isNotBlank() }) foreignAt = now
        return pairing
    }

    fun line(now: Long): Line = when {
        found -> Line.FOUND
        foreignAt?.let { now - it < FOREIGN_MS } == true -> Line.FOREIGN
        now - openedAt >= WHERE_AFTER_MS -> Line.WHERE
        else -> Line.LOOKING
    }

    companion object {
        const val WHERE_AFTER_MS = 8_000L
        const val FOREIGN_MS = 2_500L
    }
}

/**
 * The automatic zoom: in when the reader sees a code too small to read, back out when that did not help,
 * never again once he has zoomed himself.
 */
class AutoZoom {
    private var inAt: Long? = null
    private var restUntil = 0L
    private var byHand = false

    /** The reader wants [ratio]. True = do it. */
    fun wanted(ratio: Float, now: Long): Boolean {
        if (byHand || inAt != null || now < restUntil || ratio <= 1.05f) return false
        inAt = now
        return true
    }

    /** True once when the zoom brought nothing: go back to the whole picture. */
    fun giveUp(now: Long): Boolean {
        val t = inAt ?: return false
        if (byHand || now - t < HOLD_MS) return false
        inAt = null
        restUntil = now + REST_MS
        return true
    }

    fun pinched() { byHand = true }

    companion object {
        const val HOLD_MS = 2_500L
        const val REST_MS = 1_500L
    }
}
