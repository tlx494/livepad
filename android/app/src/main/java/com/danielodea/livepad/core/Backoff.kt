package com.danielodea.livepad.core

import kotlin.random.Random

/** Exponential reconnect backoff with jitter. */
class Backoff(
    private val baseMs: Long = 500,
    private val maxMs: Long = 10_000,
    private val jitter: Double = 0.2,
    private val random: () -> Double = { Random.nextDouble(-1.0, 1.0) },
) {
    private var attempt = 0

    fun next(): Long {
        val raw = (baseMs shl attempt.coerceAtMost(20)).coerceAtMost(maxMs)
        if (raw < maxMs) attempt++
        return (raw * (1 + jitter * random())).toLong().coerceAtLeast(0)
    }

    fun reset() {
        attempt = 0
    }
}
