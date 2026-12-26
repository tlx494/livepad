package com.danielodea.livepad.audio

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.ModelDownloadListener
import android.speech.RecognitionListener
import android.speech.RecognitionPart
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import com.danielodea.livepad.core.AudioBacklog
import com.danielodea.livepad.core.AudioChunk
import com.danielodea.livepad.core.AudioFrame
import com.danielodea.livepad.core.DeafWatch
import com.danielodea.livepad.core.ListenLadder
import com.danielodea.livepad.core.ListenMode
import com.danielodea.livepad.core.ListenStep
import com.danielodea.livepad.core.LocalSession
import com.danielodea.livepad.core.MicNote
import com.danielodea.livepad.core.PackChoice
import com.danielodea.livepad.core.PhoneSegments
import com.danielodea.livepad.core.Replays
import com.danielodea.livepad.core.SpeechGate
import com.danielodea.livepad.core.SpokenPart
import com.danielodea.livepad.core.levelOfRms
import com.danielodea.livepad.diag.Diag
import com.danielodea.livepad.protocol.Segment
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Locale
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** What this phone can do by itself: is there a recogniser that needs no network, and has it the language. */
object PhoneSpeech {
    fun available(ctx: Context): Boolean =
        Build.VERSION.SDK_INT >= 31 && runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx) }.getOrDefault(false)

    /** The phone's language first when it is English, then Australian, British, American. */
    private fun wanted(chosen: String? = null): List<String> {
        if (chosen != null) return listOf(chosen)
        val own = Locale.getDefault().toLanguageTag()
        return (listOf(own).filter { it.startsWith("en") } + listOf("en-AU", "en-GB", "en-US")).distinct()
    }

    fun intent(language: String): Intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)

    /** Null = it can listen now in [PackChoice.language] (or Android would not say, and trying is the only way to know). */
    suspend fun check(ctx: Context, chosen: String? = null): Pair<PackChoice, MicNote?> {
        val fallback = PackChoice.Ready(wanted(chosen).first())
        if (Build.VERSION.SDK_INT < 31 || !available(ctx)) return fallback to MicNote.NoRecogniser
        if (Build.VERSION.SDK_INT < 33) return fallback to null
        val support = support(ctx)
        if (support == null) { Diag.log("mic", "language packs: Android does not say"); return fallback to null }
        Diag.log("mic", "language packs: installed ${support.installedOnDeviceLanguages}, pending ${support.pendingOnDeviceLanguages}, " +
            "to download ${support.supportedOnDeviceLanguages.filter { it.startsWith("en") }}")
        return when (val c = PackChoice.of(support.installedOnDeviceLanguages, support.pendingOnDeviceLanguages, support.supportedOnDeviceLanguages, wanted(chosen))) {
            null -> fallback to MicNote.NoRecogniser
            is PackChoice.Ready -> c to null
            is PackChoice.Pending -> c to MicNote.PackScheduled(c.language)
            is PackChoice.Download -> c to MicNote.PackMissing(c.language)
        }
    }

    @RequiresApi(33)
    private suspend fun support(ctx: Context): RecognitionSupport? {
        val answer = CompletableDeferred<RecognitionSupport?>()
        val rec = runCatching { SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx) }.getOrNull() ?: return null
        return try {
            rec.checkRecognitionSupport(intent(wanted().first()), ctx.mainExecutor, object : RecognitionSupportCallback {
                override fun onSupportResult(s: RecognitionSupport) { answer.complete(s) }
                override fun onError(error: Int) { Diag.log("mic", "language pack check: error $error"); answer.complete(null) }
            })
            withTimeoutOrNull(SUPPORT_TIMEOUT_MS) { answer.await() }
        } catch (e: Exception) {
            Diag.log("mic", "language pack check: ${e.message}")
            null
        } finally { rec.destroy() }
    }

    /** Asks Android for the language pack; [onNote] follows it. Main thread. */
    fun download(ctx: Context, language: String, onNote: (MicNote) -> Unit) {
        if (Build.VERSION.SDK_INT < 33) { onNote(MicNote.NoRecogniser); return }
        val rec = SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx)
        Diag.log("mic", "language pack $language: download asked for")
        if (Build.VERSION.SDK_INT < 34) {
            rec.triggerModelDownload(intent(language))
            onNote(MicNote.PackScheduled(language))
            Handler(Looper.getMainLooper()).postDelayed({ rec.destroy() }, SUPPORT_TIMEOUT_MS)
            return
        }
        onNote(MicNote.PackLoading(language))
        fun end(note: MicNote) { Diag.log("mic", "language pack: $note"); onNote(note); rec.destroy() }
        rec.triggerModelDownload(intent(language), ctx.mainExecutor, object : ModelDownloadListener {
            override fun onProgress(completedPercent: Int) = onNote(MicNote.PackLoading(language, completedPercent))
            override fun onSuccess() = end(MicNote.PackReady(language))
            override fun onScheduled() = end(MicNote.PackScheduled(language))
            override fun onError(error: Int) { Diag.log("mic", "language pack: error $error"); end(MicNote.PackFailed(language)) }
        })
    }

    /** Long, because the first time after a restart the recogniser itself has to start; the mic already records. */
    private const val SUPPORT_TIMEOUT_MS = 10_000L
}

/**
 * Listens with Android's on-device recogniser until [finish]: sentence after sentence, through silences and errors
 * ([ListenLadder] decides, [PhoneSegments] makes the transcript lines). Main thread only.
 *
 * While LivePad records ([ListenMode.FED]) it can begin in the past: [start] takes the session time to begin at and
 * reads from [backlog], and a session that broke is heard again from the end of its last line.
 *
 * @param now session time
 * @param onCapture true: record and [feed] me; false: release the mic, the recogniser opens it itself
 */
@RequiresApi(31)
class PhoneRecogniser(
    private val ctx: Context,
    private val language: String,
    private val backlog: AudioBacklog,
    private val now: () -> Long,
    private val onCapture: (Boolean) -> Unit,
    private val onSegment: (Segment) -> Unit,
    private val onLevel: (Double) -> Unit,
    private val onStopped: (MicNote) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val ladder = ListenLadder(ListenMode.forSdk(Build.VERSION.SDK_INT), language)
    private val segments = PhoneSegments(LocalSession::newSegmentId)
    private val deaf = DeafWatch()
    private val gate = SpeechGate()
    private val queue = LinkedBlockingQueue<AudioChunk>()
    private var run: Run? = null
    private var done = false
    private var startedAt = 0L

    /** Where the next session begins to hear (session time). */
    private var from = 0L
    private val replays = Replays()

    /** How far the recogniser has been given the sound, in session time; speech that went in without words so far. */
    private var heardTo = 0L
    private var lastWordsAt = 0L

    fun start(fromT: Long) {
        startedAt = now()
        from = fromT
        Diag.log("mic", "phone listens in $language, mode ${ladder.mode}, from ${startedAt - fromT} ms ago")
        begin()
    }

    /** Someone else listens from here on, or nobody: the last words still come in, for a moment. */
    fun finish() {
        if (done) return
        done = true
        val r = run ?: return close()
        r.stop()
        val wait = if (r.mode != ListenMode.FED) LAST_WORDS_MS else (if (r.ready) LAST_FED_MS else READY_MS) + queue.sumOf { it.t1 - it.t0 } / CATCH_UP
        main.postDelayed({ if (run === r) { Diag.log("mic", "last words did not come in time"); close() } }, wait)
    }

    /** A recorded chunk. One that comes between two sessions is read from [backlog] by the next. */
    fun feed(c: AudioChunk) { if (!done && run?.mode == ListenMode.FED) queue.offer(c) }

    /** The recogniser took [c] in. */
    private fun took(c: AudioChunk) {
        heardTo = c.t1
        val speech = gate.isSpeech(c.level)
        if (speech) segments.loud(c.t0)
        // a backlog goes in faster than it was said: give it the time too
        if (deaf.onAudio(if (speech) c.level else 0.0, c.t1 - c.t0) && !done && run?.ready == true && now() - lastWordsAt >= DEAF_MS) {
            ladder.onDeaf()?.let { Diag.log("mic", "speech went in, no words came out"); next(it, broke = false) }
        }
    }

    private fun begin() {
        val mode = ladder.mode
        onCapture(mode == ListenMode.FED)
        lastWordsAt = now()
        heardTo = from
        queue.clear()
        if (mode == ListenMode.FED) backlog.from(from).forEach(queue::offer)
        run = Run(mode).also { it.start() }
    }

    /** [broke]: the session ended without having been asked to; what it had not made a line of is heard again ([Replays]). */
    private fun next(step: ListenStep, broke: Boolean, busy: Boolean = false) {
        val was = run
        run = null
        was?.close()
        if (broke && !done && was?.mode == ListenMode.FED && step is ListenStep.Again && (busy || replays.again(from))) {
            segments.forget()
        } else {
            segments.flush()?.let(onSegment)
            from = maxOf(from, if (was?.mode == ListenMode.FED) heardTo else now())
        }
        if (done) return
        when (step) {
            is ListenStep.Again -> {
                if (was != null && was.mode != ladder.mode) Diag.log("mic", "now mode ${ladder.mode}")
                main.postDelayed({ if (!done && run == null) begin() }, step.delayMs)
            }
            is ListenStep.StopWith -> { done = true; Diag.log("mic", "phone stopped listening: ${step.note}"); onStopped(step.note) }
        }
    }

    private fun close() {
        run?.close(); run = null
        segments.flush()?.let(onSegment)
    }

    /** One session of the recogniser. */
    private inner class Run(val mode: ListenMode) : RecognitionListener {
        private val rec = SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx)
        private var read: ParcelFileDescriptor? = null
        @Volatile private var open = true
        @Volatile private var feeding = true
        private var based = false
        var ready = false
            private set
        private val live get() = run === this

        fun start() {
            rec.setRecognitionListener(this)
            val i = PhoneSpeech.intent(language)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            if (Build.VERSION.SDK_INT >= 33) i.putExtra(RecognizerIntent.EXTRA_MASK_OFFENSIVE_WORDS, false)
                .putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
            if (Build.VERSION.SDK_INT >= 34) i.putExtra(RecognizerIntent.EXTRA_REQUEST_WORD_TIMING, true)
            if (Build.VERSION.SDK_INT >= 33 && mode == ListenMode.FED) {
                val (r, w) = ParcelFileDescriptor.createPipe()
                read = r
                i.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, r)
                    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, AudioFrame.SAMPLE_RATE)
                    .putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
                write(w)
            } else if (Build.VERSION.SDK_INT >= 33 && mode == ListenMode.OWN_SEGMENTS) {
                i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, SILENCE_MS)
                    .putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS)
            }
            rec.startListening(i)
            main.postDelayed({
                if (live && !ready) { Diag.log("mic", "recogniser not ready after $READY_MS ms"); next(ladder.onError(ListenLadder.ERROR_NOT_READY), broke = true) }
            }, READY_MS)
        }

        private fun write(w: ParcelFileDescriptor) = thread(name = "livepad-speech-feed", isDaemon = true) {
            try {
                ParcelFileDescriptor.AutoCloseOutputStream(w).use { out ->
                    while (open) {
                        val c = queue.poll(FEED_POLL_MS, TimeUnit.MILLISECONDS)
                        if (c == null) { if (feeding) continue else break }
                        if (!based) { based = true; main.post { if (live) segments.start(c.t0) } }
                        out.write(bytes(c.pcm))
                        if (queue.isNotEmpty()) Thread.sleep((c.t1 - c.t0) / CATCH_UP)
                        main.post { if (live) took(c) }
                    }
                }
            } catch (e: java.io.IOException) {
                if (!open) return@thread
                main.post {
                    if (!live) return@post
                    Diag.log("mic", "feed closed by the recogniser: ${e.message}")
                    next(ladder.onError(ListenLadder.ERROR_FEED_CLOSED), broke = true)
                }
            }
        }

        private fun bytes(pcm: ShortArray): ByteArray {
            val b = ByteArray(pcm.size * 2)
            for (i in pcm.indices) { b[2 * i] = pcm[i].toByte(); b[2 * i + 1] = (pcm[i].toInt() shr 8).toByte() }
            return b
        }

        /** No more audio: what was said is still worked out. */
        fun stop() {
            feeding = false
            if (mode != ListenMode.FED) rec.stopListening()
        }

        fun close() {
            open = false
            runCatching { rec.destroy() }
            closeRead()
        }

        private fun closeRead() { read?.let { r -> runCatching { r.close() } }; read = null }

        override fun onReadyForSpeech(params: Bundle?) {
            closeRead() // the recogniser has its own copy now
            ready = true
            if (live) { lastWordsAt = now(); Diag.log("mic", "recogniser ready after ${lastWordsAt - startedAt} ms") }
            if (live && mode != ListenMode.FED) segments.start(now())
        }

        override fun onBeginningOfSpeech() { if (live && mode != ListenMode.FED) segments.loud(now()) }

        override fun onRmsChanged(rmsdB: Float) {
            if (!live || mode == ListenMode.FED) return
            val level = levelOfRms(rmsdB)
            if (level >= DeafWatch.SPEECH_LEVEL) segments.loud(now())
            onLevel(level)
        }

        override fun onPartialResults(b: Bundle) {
            if (!live) return
            segments.partial(text(b), position())?.let { heard(it) }
        }

        override fun onSegmentResults(b: Bundle) {
            if (!live) return
            segments.final(text(b), parts(b), position())?.let { heard(it) }
        }

        override fun onResults(b: Bundle) {
            if (!live) return
            segments.final(text(b), parts(b), position())?.let { heard(it) }
            next(ladder.onEnd(), broke = false)
        }

        override fun onEndOfSegmentedSession() { if (live) next(ladder.onEnd(), broke = true) }

        override fun onError(error: Int) {
            if (!live) return
            if (error != ListenLadder.ERROR_NO_MATCH && error != ListenLadder.ERROR_SPEECH_TIMEOUT) Diag.log("mic", "recogniser error $error in mode $mode")
            val silence = error == ListenLadder.ERROR_NO_MATCH || error == ListenLadder.ERROR_SPEECH_TIMEOUT
            // busy: the recogniser of a moment ago is still finishing; it has heard nothing of this yet
            val busy = error == ListenLadder.ERROR_BUSY || error == ListenLadder.ERROR_TOO_MANY_REQUESTS
            next(ladder.onError(error), broke = !silence, busy = busy)
        }

        private fun heard(s: Segment) {
            if (!ladder.heard) Diag.log("mic", "first words after ${now() - startedAt} ms in mode $mode")
            if (s.final) Diag.log("mic", "line of ${s.text.length} characters, ${s.words.size} timed words")
            ladder.onText(); deaf.onText(); lastWordsAt = now()
            if (s.final) from = maxOf(from, s.t1)
            onSegment(s)
        }

        /** The session time of what it is hearing: now, or where the sound it was given has got to. */
        private fun position(): Long = if (mode == ListenMode.FED) heardTo else now()

        private fun text(b: Bundle): String = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

        private fun parts(b: Bundle): List<SpokenPart> {
            if (Build.VERSION.SDK_INT < 34) return emptyList()
            return b.getParcelableArrayList(SpeechRecognizer.RECOGNITION_PARTS, RecognitionPart::class.java).orEmpty()
                .map { SpokenPart(it.formattedText ?: it.rawText, it.timestampMillis) }
        }

        override fun onBufferReceived(buffer: ByteArray?) = Unit
        override fun onEndOfSpeech() = Unit
        override fun onEvent(eventType: Int, params: Bundle?) = Unit
    }

    private companion object {
        const val FEED_POLL_MS = 200L
        const val SILENCE_MS = 10_000
        const val LAST_WORDS_MS = 3000L
        const val LAST_FED_MS = 10_000L       // after the last of a backlog has gone in
        const val DEAF_MS = 8000L
        const val READY_MS = 40_000L          // a recogniser that was not running took 21 s on the emulator
        /**
         * How many times faster than it was said a backlog goes in. The recogniser takes all it is given at once and
         * then skips words: four times lost half a sentence on the emulator, twice lost nothing.
         */
        const val CATCH_UP = 2L
    }
}
