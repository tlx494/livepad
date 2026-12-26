package com.danielodea.livepad.ui.kit

import java.util.Locale
import kotlin.math.ceil

/** Figures shown by the readouts (timecode, time left, spend). Pure, tested on the JVM. */
object Readout {
    /** `m:ss` for a transcript line, from the session's first event. Negative clamps to 0:00. */
    fun timecode(ms: Long): String {
        val s = (ms.coerceAtLeast(0) / 1000)
        return "%d:%02d".format(Locale.ROOT, s / 60, s % 60)
    }

    /** Under a minute `32 s`, longer `1:05`. */
    fun duration(seconds: Int): String =
        if (seconds < 60) "${seconds.coerceAtLeast(0)} s" else "%d:%02d".format(Locale.ROOT, seconds / 60, seconds % 60)

    /** Money is always A$ with two decimals. */
    fun aud(x: Double): String = "A$" + "%.2f".format(Locale.ROOT, x)

    /** Seconds left of a warm-up estimate [etaMs] received [elapsedMs] ago, rounded up; null without an estimate. */
    fun secondsLeft(etaMs: Long?, elapsedMs: Long): Int? = etaMs?.let { ceil((it - elapsedMs).coerceAtLeast(0) / 1000.0).toInt() }

    /** How much of the warm-up is left, 1 at the start to 0 at the end. */
    fun warmFraction(etaMs: Long?, elapsedMs: Long): Float =
        if (etaMs == null || etaMs <= 0) 0f else ((etaMs - elapsedMs).toFloat() / etaMs).coerceIn(0f, 1f)

    fun spendFraction(spent: Double, cap: Double): Float = if (cap <= 0) 0f else (spent / cap).toFloat().coerceIn(0f, 1f)

    enum class Tone { NORMAL, HIGH, PAUSED }

    /** Spend turns to warn at 80 % of the session cap and when paused. */
    fun spendTone(spent: Double, cap: Double, paused: Boolean): Tone = when {
        paused -> Tone.PAUSED
        spendFraction(spent, cap) >= 0.8f -> Tone.HIGH
        else -> Tone.NORMAL
    }
}
