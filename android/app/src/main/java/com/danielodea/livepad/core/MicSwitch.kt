package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.SessionState

/*
 * Round 4 (U): who listens while the mic is on. The computer, whenever it is connected and can; this phone, when
 * it is not, so the phone works by itself.
 * Pure Kotlin; audio/MicService.kt carries the moves out.
 */

/** A piece of recorded sound; [t0] is the session time of its first sample. */
class AudioChunk(val pcm: ShortArray, val t0: Long, val level: Double) {
    val t1: Long get() = t0 + pcm.size * 1000L / AudioFrame.SAMPLE_RATE
}

/** The last [keepMs] of sound, so that whoever takes over can start where the other one stopped. */
class AudioBacklog(private val keepMs: Long = KEEP_MS) {
    private val chunks = ArrayDeque<AudioChunk>()

    fun add(c: AudioChunk) {
        chunks.addLast(c)
        while (chunks.first().t1 < c.t1 - keepMs) chunks.removeFirst()
    }

    /** Everything from session time [t] on; a chunk across it counts when most of it is after. */
    fun from(t: Long): List<AudioChunk> = chunks.filter { (it.t0 + it.t1) / 2 >= t }

    companion object {
        /** A network that goes silent is noticed within 10 s (LivePadClient's ping); 60 s is under 2 MB. */
        const val KEEP_MS = 60_000L
    }
}

/** Tells speech from the room: louder than a floor that follows the quietest recent sound. */
class SpeechGate {
    private var floor = 0.004

    fun isSpeech(level: Double): Boolean {
        floor = minOf(level, floor * RISE).coerceAtLeast(MIN_FLOOR)
        return level >= maxOf(DeafWatch.SPEECH_LEVEL, floor * OVER_FLOOR)
    }

    private companion object {
        const val MIN_FLOOR = 0.0005
        const val RISE = 1.01        // per 100 ms chunk: a steady noise is taken as the room after some 15 s
        const val OVER_FLOOR = 2.5
    }
}

/** The next listener, and the session time from which the sound is its own. Everything before stays with the other. */
data class MicMove(val to: MicRoute, val fromT: Long)

/**
 * The choice while the mic is on:
 * - the computer drops: the phone takes over at once, from the first speech after the last line the computer
 *   finished (it may never have heard the rest);
 * - the computer is back: it takes over at the next pause, so no phrase is cut in two;
 * - a connection that comes and goes while he talks changes nothing until that pause.
 * Times are session times.
 */
class MicSwitch(private val pauseMs: Long = 700, private val keepMs: Long = AudioBacklog.KEEP_MS) {
    private class Heard(val t0: Long, val t1: Long, val speech: Boolean)

    private val gate = SpeechGate()
    private val heard = ArrayDeque<Heard>()
    private var ready = false
    private var phoneCan = true
    private var finishedTo = Long.MIN_VALUE
    private var lastSpeech: Long? = null

    /** The computer left while the phone could not take over: its sound waits. */
    private var waiting = false

    lateinit var listener: MicRoute
        private set

    fun start(computerReady: Boolean, now: Long): MicMove {
        ready = computerReady
        return move(if (ready) MicRoute.COMPUTER else MicRoute.PHONE, now)
    }

    /** The computer became able to listen, or no longer is. */
    fun onComputer(nowReady: Boolean, now: Long): MicMove? {
        if (nowReady == ready) return null
        ready = nowReady
        return when {
            listener == MicRoute.PHONE -> if (ready && quiet(now)) move(MicRoute.COMPUTER, end(now)) else null
            !ready -> if (phoneCan) move(MicRoute.PHONE, unfinished(now)) else { waiting = true; null }
            waiting -> move(MicRoute.COMPUTER, unfinished(now))
            else -> null
        }
    }

    /** Whether this phone can make words by itself, once that is known. */
    fun onPhone(can: Boolean, now: Long): MicMove? {
        phoneCan = can
        return if (can && waiting) move(MicRoute.PHONE, unfinished(now)) else null
    }

    /** Sound went to the present listener. */
    fun onAudio(t0: Long, t1: Long, level: Double): MicMove? {
        val speech = gate.isSpeech(level)
        heard.addLast(Heard(t0, t1, speech))
        while (heard.first().t1 < t1 - keepMs) heard.removeFirst()
        if (speech) lastSpeech = t1
        return if (listener == MicRoute.PHONE && ready && quiet(t1)) move(MicRoute.COMPUTER, t1) else null
    }

    /** The computer finished a line that ends at [t1]. */
    fun onComputerLine(t1: Long) { finishedTo = maxOf(finishedTo, t1) }

    private fun quiet(now: Long): Boolean = lastSpeech.let { it == null || now - it >= pauseMs }

    private fun end(now: Long): Long = heard.lastOrNull()?.t1 ?: now

    /** The first speech the computer has not made a line of, with a little before it; nothing unfinished = now. */
    private fun unfinished(now: Long): Long {
        val first = heard.firstOrNull { it.speech && it.t1 > finishedTo + SLACK_MS } ?: return end(now)
        return maxOf(first.t0 - LEAD_MS, finishedTo, heard.first().t0)
    }

    private fun move(to: MicRoute, fromT: Long): MicMove {
        listener = to
        waiting = false
        // the phone makes the lines up to here itself
        if (to == MicRoute.COMPUTER) finishedTo = maxOf(finishedTo, fromT)
        return MicMove(to, fromT)
    }

    companion object {
        private const val LEAD_MS = 300L
        private const val SLACK_MS = 150L

        /** Where the last line the computer made of speech ends, or null. */
        fun computerLineEnd(state: SessionState?): Long? =
            state?.segments?.filter { it.final && it.src != "typed" && !it.id.startsWith(LocalSession.PHONE_SEGMENT_PREFIX) }?.maxOfOrNull { it.t1 }
    }
}
