package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.MIC_IDLE_MS
import com.danielodea.livepad.protocol.Segment
import com.danielodea.livepad.protocol.Word

/*
 * Round 4 (U): words without a computer. The phone's own recogniser (Android's on-device SpeechRecognizer) is
 * driven by audio/PhoneRecogniser.kt; every decision about it is here, free of Android types.
 */

/** Where the mic's words are made: the paired computer while it is there and can, else this phone. */
enum class MicRoute {
    COMPUTER, PHONE;

    companion object {
        fun of(connected: Boolean, speechAvailable: Boolean?): MicRoute =
            if (connected && speechAvailable != false) COMPUTER else PHONE
    }
}

/** What `mic.off` means here; null: a hand moved on this phone that the computer did not see, so the mic stays on. */
fun micOffNote(why: String?, sinceTouchMs: Long): MicNote? = when {
    why != "idle" -> MicNote.Doubled
    sinceTouchMs < MIC_IDLE_MS -> null
    else -> MicNote.Idle
}

/** Why the mic is not listening, said in a popover on its button. [language] is a BCP 47 tag. */
sealed interface MicNote {
    data object Denied : MicNote
    /** The computer hears the same voice. */
    data object Doubled : MicNote
    /** Nobody said, drew or touched anything for ten minutes, and the sound is paid for. */
    data object Idle : MicNote
    /** This phone has no recogniser that works without a network. */
    data object NoRecogniser : MicNote
    data class PackMissing(val language: String) : MicNote
    /** [percent] null until Android reports progress. */
    data class PackLoading(val language: String, val percent: Int? = null) : MicNote
    /** Android took the request and downloads it when it sees fit. */
    data class PackScheduled(val language: String) : MicNote
    data class PackReady(val language: String) : MicNote
    data class PackFailed(val language: String) : MicNote
    /** The recogniser gave up; [code] is SpeechRecognizer.ERROR_*. */
    data class Stopped(val code: Int) : MicNote
}

/** Which language pack to listen with. */
sealed interface PackChoice {
    val language: String
    data class Ready(override val language: String) : PackChoice
    data class Pending(override val language: String) : PackChoice
    data class Download(override val language: String) : PackChoice

    companion object {
        /**
         * [wanted] in order of preference. A pack that is on the phone wins over a better match that is not (he can
         * speak now); then one on its way; then one to download. Null = the recogniser knows no such language.
         */
        fun of(installed: List<String>, pending: List<String>, downloadable: List<String>, wanted: List<String>): PackChoice? {
            match(installed, wanted)?.let { return Ready(it) }
            match(pending, wanted)?.let { return Pending(it) }
            match(downloadable, wanted)?.let { return Download(it) }
            return null
        }

        private fun norm(tag: String) = tag.replace('_', '-').lowercase()
        private fun language(tag: String) = norm(tag).substringBefore('-')

        private fun match(have: List<String>, wanted: List<String>): String? {
            for (w in wanted) have.firstOrNull { norm(it) == norm(w) }?.let { return it }
            for (w in wanted) have.firstOrNull { language(it) == language(w) }?.let { return it }
            return null
        }
    }
}

/** How the recogniser gets its audio. Tried in this order; the first that gives words stays. */
enum class ListenMode {
    /** LivePad records and feeds it: exact times, the level ring, no gap between sentences. */
    FED,
    /** It opens the mic itself and returns sentence after sentence. */
    OWN_SEGMENTS,
    /** It opens the mic itself for one sentence at a time. */
    OWN_SINGLE;

    companion object {
        fun forSdk(sdk: Int): List<ListenMode> = if (sdk >= 33) entries.toList() else listOf(OWN_SINGLE)
    }
}

/** What to do after the recogniser ended or failed. */
sealed interface ListenStep {
    data class Again(val delayMs: Long) : ListenStep
    data class StopWith(val note: MicNote) : ListenStep
}

/**
 * Keeps the phone listening until he stops it: silence never ends it, an error retries, a way of listening that
 * gives no words gives way to the next one.
 */
class ListenLadder(private val modes: List<ListenMode>, private val language: String) {
    private var at = 0
    private var failures = 0
    private var busy = 0
    private var silences = 0

    /** Words came in the current mode. */
    var heard = false
        private set

    val mode: ListenMode get() = modes[at]

    fun onText() { heard = true; failures = 0; busy = 0; silences = 0 }

    /** A session ended the ordinary way. */
    fun onEnd(): ListenStep = ListenStep.Again(0)

    /** Speech went in for a while and no words came out. Null = stay. */
    fun onDeaf(): ListenStep? = if (heard) null else nextMode()

    fun onError(code: Int): ListenStep = when (code) {
        ERROR_NO_MATCH, ERROR_SPEECH_TIMEOUT -> {
            // silence, when it opens the mic itself; when it is fed, a session should outlast any silence
            silences++
            if (mode == ListenMode.FED && !heard && silences >= 3) nextMode() ?: ListenStep.Again(0) else ListenStep.Again(0)
        }
        ERROR_PERMISSION -> ListenStep.StopWith(MicNote.Denied)
        ERROR_LANGUAGE_NOT_SUPPORTED, ERROR_LANGUAGE_UNAVAILABLE -> ListenStep.StopWith(MicNote.PackMissing(language))
        // the recogniser of a moment ago may still be working out its last words: no reason to listen another way
        ERROR_BUSY, ERROR_TOO_MANY_REQUESTS -> {
            busy++
            if (busy <= BUSY_RETRIES) ListenStep.Again(minOf(RETRY_MS * busy, BUSY_WAIT_MS)) else ListenStep.StopWith(MicNote.Stopped(code))
        }
        else -> {
            failures++
            // dropping out is not refusing: a recogniser that is only just starting does it once or twice
            val retries = if (heard || code == ERROR_SERVER_DISCONNECTED || code == ERROR_FEED_CLOSED) 4 else 1
            if (failures <= retries) ListenStep.Again(RETRY_MS * failures) else nextMode() ?: ListenStep.StopWith(MicNote.Stopped(code))
        }
    }

    private fun nextMode(): ListenStep? {
        if (at >= modes.lastIndex) return null
        at++; failures = 0; busy = 0; silences = 0; heard = false
        return ListenStep.Again(0)
    }

    companion object {
        const val RETRY_MS = 300L
        const val BUSY_RETRIES = 12
        const val BUSY_WAIT_MS = 1000L

        // SpeechRecognizer.ERROR_*
        const val ERROR_SPEECH_TIMEOUT = 6
        const val ERROR_NO_MATCH = 7
        const val ERROR_BUSY = 8
        const val ERROR_PERMISSION = 9
        const val ERROR_TOO_MANY_REQUESTS = 10
        const val ERROR_SERVER_DISCONNECTED = 11
        const val ERROR_LANGUAGE_NOT_SUPPORTED = 12
        const val ERROR_LANGUAGE_UNAVAILABLE = 13

        // LivePad's own
        const val ERROR_NOT_READY = -1
        const val ERROR_FEED_CLOSED = -2
    }
}

/** How often the same stretch of sound is given again after a session broke, so a sound that breaks it cannot loop. */
class Replays(private val limit: Int = 4) {
    private var at = Long.MIN_VALUE
    private var count = 0

    /** True when the sound from [from] on may go in once more; counts it. */
    fun again(from: Long): Boolean {
        if (from != at) { at = from; count = 0 }
        return ++count <= limit
    }
}

/** Counts speech that went in since words last came out. */
class DeafWatch(private val limitMs: Long = 8000) {
    private var loudMs = 0L

    fun onText() { loudMs = 0 }

    /** True once, when [limitMs] of speech went by without a word. */
    fun onAudio(level: Double, ms: Long): Boolean {
        if (level < SPEECH_LEVEL) return false
        loudMs += ms
        if (loudMs < limitMs) return false
        loudMs = 0
        return true
    }

    companion object {
        /** RMS 0..1 above which a chunk counts as speech. */
        const val SPEECH_LEVEL = 0.01
    }
}

/** A recognised word and its offset from the start of the recogniser's session. */
data class SpokenPart(val text: String, val offsetMs: Long)

/**
 * Turns the recogniser's results into transcript segments in session time. One segment at a time: partial texts
 * update it, a final text closes it.
 */
class PhoneSegments(private val newId: () -> String) {
    private var base = 0L
    private var id: String? = null
    private var onset: Long? = null
    private var lastLoud: Long? = null
    private var lastEnd = Long.MIN_VALUE
    private var shown: Segment? = null

    /** A recogniser session begins; [firstSampleT] is the session time of its first audio. */
    fun start(firstSampleT: Long) { base = firstSampleT }

    /** Speech was heard at [t]. */
    fun loud(t: Long) {
        if (onset == null) onset = t
        lastLoud = t
    }

    fun partial(text: String, now: Long): Segment? {
        val clean = text.trim()
        if (clean.isEmpty()) return null
        return segment(clean, emptyList(), final = false, now).also { shown = it }
    }

    fun final(text: String, parts: List<SpokenPart>, now: Long): Segment? {
        val clean = text.trim()
        if (clean.isEmpty()) return flush()
        return close(segment(clean, words(parts, now), final = true, now))
    }

    /** The session ended under an unfinished line: its words are kept as they stand. */
    fun flush(): Segment? = shown?.let { close(it.copy(final = true)) }

    /** The unfinished line is going to be heard again: no line of it. It keeps its id, so it changes in place. */
    fun forget() { onset = null; lastLoud = null; shown = null }

    private fun close(s: Segment): Segment {
        lastEnd = s.t1
        id = null; onset = null; lastLoud = null; shown = null
        return s
    }

    private fun segment(text: String, words: List<Word>, final: Boolean, now: Long): Segment {
        val sid = id ?: newId().also { id = it }
        // a text arrives a moment after its first word: without a heard onset, take half a second off
        val start = words.firstOrNull()?.t0 ?: maxOf(shown?.t0 ?: onset ?: (now - LATENCY_MS), lastEnd)
        val end = words.lastOrNull()?.t1 ?: lastLoud ?: now
        return Segment(sid, text, words, final, src = "stt", t0 = start, t1 = maxOf(end, start))
    }

    /**
     * Word times, when the recogniser gave any. Offsets count from the start of its session; one that restarts them
     * with each segment would put the words before the last line, so those are moved to where speech was heard.
     */
    private fun words(parts: List<SpokenPart>, now: Long): List<Word> {
        val said = parts.filter { it.text.isNotBlank() }
        if (said.isEmpty() || said.all { it.offsetMs == 0L } && said.size > 1) return emptyList()
        val first = base + said.first().offsetMs
        val shift = if (lastEnd != Long.MIN_VALUE && first < lastEnd - OVERLAP_MS) (onset ?: shown?.t0 ?: lastEnd) - first else 0L
        return said.mapIndexed { i, p ->
            val t0 = base + p.offsetMs + shift
            val next = said.getOrNull(i + 1)?.let { base + it.offsetMs + shift }
            Word(p.text.trim(), t0, minOf(next ?: maxOf(minOf(t0 + WORD_MS, now), t0), t0 + LONGEST_WORD_MS).coerceAtLeast(t0))
        }
    }

    private companion object {
        const val LATENCY_MS = 500L
        const val OVERLAP_MS = 300L
        const val WORD_MS = 400L
        const val LONGEST_WORD_MS = 1500L
    }
}

/** The recogniser's own loudness (dB, about -2 to 10) as the RMS 0..1 the level ring draws. */
fun levelOfRms(db: Float): Double {
    val f = ((db + 2.0) / 12.0).coerceIn(0.0, 1.0)
    return (f / 2.5) * (f / 2.5)
}
