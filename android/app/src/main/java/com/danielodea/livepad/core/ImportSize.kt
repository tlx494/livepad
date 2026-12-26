package com.danielodea.livepad.core

import kotlin.math.max
import kotlin.math.roundToInt

/** Sizes for a picture brought in: at most [LONG] px on the long side before upload. */
object ImportSize {
    const val LONG = 2048

    fun target(w: Int, h: Int): Pair<Int, Int> {
        val long = max(w, h)
        if (long <= LONG) return w to h
        val k = LONG.toDouble() / long
        return (w * k).roundToInt() to (h * k).roundToInt()
    }
}
