package com.danielodea.livepad.core

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The mark beside the mic while it listens: his voice as loopy handwriting that runs away to the left and fades
 * (mockup `.archive/mic-r2`, "Scribble"). Louder is a bigger loop; silence is a nearly flat line. Lengths are in
 * dp, so the numbers are the mockup's. No Android and no allocation per frame.
 */
class Scribble(private val width: Float = WIDTH, private val height: Float = HEIGHT) {
    private val age = FloatArray(MAX)
    private val dx = FloatArray(MAX)
    private val dy = FloatArray(MAX)
    private var first = 0
    var size = 0
        private set
    private var phase = 0f

    /** The level as it is drawn, 0..1, after smoothing. */
    var level = 0f
        private set

    /** Nothing left to see: the last loop has run out. */
    val empty: Boolean get() = size == 0

    /** The newest point is the last. */
    fun x(i: Int): Float = at(i).let { width - height * INSET - age[it] + dx[it] }
    fun y(i: Int): Float = height / 2 + dy[at(i)]
    private fun at(i: Int) = (first + i) % MAX

    /**
     * [dt] seconds on, with the mic at [target] (0..1, [heard]). Off, no new line is written and what is there runs
     * out to the left.
     */
    fun step(dt: Float, target: Float, on: Boolean) {
        var left = min(dt, 0.25f)
        while (left > 0f) {
            val d = min(left, STEP)
            left -= d
            one(d, if (on) target else 0f, on)
        }
    }

    private fun one(d: Float, target: Float, on: Boolean) {
        level += (target - level) * (1 - exp(-d * if (target > level) RISE else FALL))
        phase += d * TURN
        if (phase > TWO_PI) phase -= TWO_PI
        for (i in 0 until size) age[at(i)] += d * RUN
        if (on) {
            if (size == MAX) { first = (first + 1) % MAX; size-- }
            val r = loop(level) * height
            val k = at(size)
            age[k] = 0f; dx[k] = cos(phase) * r * SLANT; dy[k] = sin(phase) * r
            size++
        }
        while (size > 0 && age[first] > width) { first = (first + 1) % MAX; size-- }
    }

    fun clear() { first = 0; size = 0; level = 0f; phase = 0f }

    companion object {
        const val WIDTH = 104f
        const val HEIGHT = 48f
        /** Where the pen point is, from the right end, as a share of the height. */
        const val INSET = 0.32f
        const val LINE = 2.25f
        /** The tail is gone at this many dp from the left, and whole at this share of the width. */
        const val FADE_FROM = 6f
        const val FADE_TO = 0.6f
        const val DOTS = 5
        private const val SLANT = 0.75f
        private const val TURN = 13f
        private const val RUN = 30f
        private const val RISE = 16f
        private const val FALL = 5f
        /** No step longer than this, so that a loop stays round when a frame is late. */
        private const val STEP = 1f / 60f
        private const val MAX = 480
        private const val TWO_PI = (2 * PI).toFloat()
        /** A quiet room, by the mic's own noise. */
        private const val ROOM = 0.006
        /** The least it moves while it listens, so that a silent line is alive. */
        private const val ALIVE = 0.03f

        /** The mic's RMS (0..1) as the level that is drawn: speech is low on that scale, and the room's own noise is none. */
        fun heard(rms: Double): Float = min(1.0, ((rms - ROOM).coerceAtLeast(0.0)) * 5).toFloat()

        /** The radius of a loop, as a share of the height. */
        fun loop(level: Float): Float = sqrt(level.coerceIn(0f, 1f)).coerceAtLeast(ALIVE) * 0.32f

        /** With the system's animations off: how many of the [DOTS] are full. */
        fun dots(level: Float): Int = (sqrt(level.coerceIn(0f, 1f)) * DOTS).roundToInt()
    }
}
