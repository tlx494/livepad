package com.danielodea.livepad.core

enum class MicHint { NONE, BLOCKED }

/**
 * Watches mic levels (RMS 0..1): nothing at all for the first [windowMs] means the mic is probably covered. Once it
 * heard anything it is fine until the next start: a pause in his words is near zero too, as the phone takes noise out.
 */
class MicMonitor(
    private val windowMs: Long = 5000,
    private val nearZero: Double = 0.002,
) {
    private var heard = false
    private var startMs: Long? = null

    fun reset() {
        heard = false; startMs = null
    }

    fun onLevel(level: Double, nowMs: Long): MicHint {
        if (startMs == null) startMs = nowMs
        if (level >= nearZero) heard = true
        return if (!heard && nowMs - startMs!! >= windowMs) MicHint.BLOCKED else MicHint.NONE
    }
}
