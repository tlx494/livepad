package com.danielodea.livepad.core

/**
 * Estimates `offset = serverNow - clientMono` from ping round trips, using the lowest-RTT sample
 * among the most recent [window] samples (docs/architecture.md, Clocks). Pongs come on the socket's thread while
 * the pen reads the time on the main one, so every use of the samples takes the lock.
 */
class ClockSync(private val window: Int = 20) {
    private data class Sample(val rtt: Long, val offset: Long)

    private val samples = ArrayDeque<Sample>()
    private var rough: Long? = null

    val offset: Long?
        @Synchronized get() = samples.minByOrNull { it.rtt }?.offset ?: rough

    val bestRtt: Long?
        @Synchronized get() = samples.minByOrNull { it.rtt }?.rtt

    /** From the `clock` message on join: no RTT known, used only until a pong arrives. */
    @Synchronized fun setRough(serverT: Long, clientNow: Long) {
        rough = serverT - clientNow
    }

    @Synchronized fun addSample(clientSend: Long, serverT: Long, clientRecv: Long) {
        val rtt = clientRecv - clientSend
        if (rtt < 0) return
        val mid = clientSend + rtt / 2.0
        samples.addLast(Sample(rtt, Math.round(serverT - mid)))
        while (samples.size > window) samples.removeFirst()
    }

    fun toSession(clientMono: Long): Long = clientMono + (offset ?: 0L)
    fun toClient(sessionT: Long): Long = sessionT - (offset ?: 0L)
}
