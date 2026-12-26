package com.danielodea.livepad.audio

import android.content.Context
import android.os.Build
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.core.AudioBacklog
import com.danielodea.livepad.core.AudioChunk
import com.danielodea.livepad.core.AudioFrame
import com.danielodea.livepad.core.MicHint
import com.danielodea.livepad.core.MicMonitor
import com.danielodea.livepad.core.MicNote
import com.danielodea.livepad.core.MicRoute
import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.core.SpeechGate
import com.danielodea.livepad.core.TestSay
import com.danielodea.livepad.core.TestWords
import com.danielodea.livepad.diag.Diag
import com.danielodea.livepad.protocol.Protocol
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString

/** What the mic test shows. [by]: who listens, once someone does. The words stay after it stopped. */
data class MicTestUi(val on: Boolean = false, val level: Double = 0.0, val by: MicRoute? = null, val say: TestSay = TestSay.STARTING, val words: TestWords = TestWords())

/**
 * The mic test in Settings: the same recording and the same listener as the mic itself, but the words come back here
 * and go nowhere else, so nothing of a test reaches a design. Main thread only. [scope] is the app's: the last words
 * may come after the screen has gone.
 */
class MicTest(private val ctx: Context, private val graph: AppGraph, private val scope: CoroutineScope) {
    private val _ui = MutableStateFlow(MicTestUi())
    val ui: StateFlow<MicTestUi> = _ui

    private class Run(val backlog: AudioBacklog = AudioBacklog(), val monitor: MicMonitor = MicMonitor(), val gate: SpeechGate = SpeechGate()) {
        var capture: MicCapture? = null
        var socket: WebSocket? = null
        var phone: PhoneRecogniser? = null
        var seq = 0L
        /** session time at which the test began: whoever listens hears it from there */
        var from = 0L
        var since: Long? = null
        var spokeAt: Long? = null
        var hint = MicHint.NONE
        var ready = false
        var stopped = false
        var end: Job? = null
    }
    private var run: Run? = null

    private fun mono() = graph.client.mono()
    private fun now() = graph.client.sessionTime(mono())

    /** The permission is asked for before this; the mic itself is off. */
    fun start() {
        if (_ui.value.on) return
        finish(run)
        val r = Run().also { run = it; it.from = now() }
        _ui.value = MicTestUi(on = true)
        r.capture = MicCapture(ctx, graph.client::sessionTime) { onChunk(r, it) }.also { it.start() }
        val at = graph.client.address ?: graph.session.pairing
        if (graph.session.computerListens && at != null) computer(r, at) else phone(r)
        r.end = scope.launch { delay(MAX_MS); stop() }
    }

    /** The sound ends here; the last words still come in for a moment. */
    fun stop() {
        val r = run ?: return
        if (r.stopped) return
        r.stopped = true
        r.end?.cancel()
        r.capture?.stop()
        _ui.value = _ui.value.copy(on = false, level = 0.0)
        if (Build.VERSION.SDK_INT >= 31) r.phone?.finish()
        // speech-to-text closes a line when it hears a pause
        r.socket?.let { s -> repeat(PAUSE_CHUNKS) { send(r, s, AudioChunk(ShortArray(AudioFrame.SAMPLES_PER_FRAME), now(), 0.0)) } }
        scope.launch { delay(LAST_WORDS_MS); finish(r) }
    }

    private fun finish(r: Run?) {
        r ?: return
        r.capture?.stop()
        r.socket?.close(1000, null)
        r.socket = null
        if (run === r) { _ui.value = _ui.value.copy(words = _ui.value.words.end()); run = null }
    }

    private fun onChunk(r: Run, c: AudioChunk) {
        if (run !== r || r.stopped) return
        r.backlog.add(c)
        r.hint = r.monitor.onLevel(c.level, mono())
        if (r.gate.isSpeech(c.level) && r.spokeAt == null) r.spokeAt = mono()
        if (r.ready) r.socket?.let { send(r, it, c) }
        if (Build.VERSION.SDK_INT >= 31) r.phone?.feed(c)
        show(r, c.level)
    }

    private fun show(r: Run, level: Double) {
        val t = mono()
        val words = _ui.value.words
        _ui.value = _ui.value.copy(level = level, say = TestSay.of(r.since?.let { t - it }, r.spokeAt?.let { t - it }, r.hint == MicHint.BLOCKED, words.text.isNotEmpty()))
    }

    private fun heard(r: Run, text: String, final: Boolean) {
        if (run !== r) return
        _ui.value = _ui.value.copy(words = _ui.value.words.heard(text, final))
        // the pause he gave it was enough
        if (r.stopped && final && r.socket != null) finish(r)
    }

    private fun send(r: Run, s: WebSocket, c: AudioChunk) { s.send(AudioFrame.encode(c.t0, r.seq++, c.pcm, c.pcm.size).toByteString()) }

    private fun computer(r: Run, at: Pairing) {
        Diag.log("mic", "test: the computer listens")
        r.socket = graph.client.http.newWebSocket(Request.Builder().url(at.micTestUrl()).build(), object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                val m = runCatching { Protocol.json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
                scope.launch {
                    if (run !== r) return@launch
                    when {
                        m["speech"]?.jsonPrimitive?.booleanOrNull == false -> toPhone(r)
                        m["ready"] != null -> {
                            r.ready = true
                            r.since = mono()
                            _ui.value = _ui.value.copy(by = MicRoute.COMPUTER)
                            r.backlog.from(Long.MIN_VALUE).forEach { send(r, webSocket, it) }
                        }
                        else -> heard(r, m["text"]?.jsonPrimitive?.contentOrNull.orEmpty(), m["final"]?.jsonPrimitive?.booleanOrNull == true)
                    }
                }
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { scope.launch { toPhone(r) } }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { scope.launch { if (run === r && r.ready) stop() } }
        })
    }

    /** The computer went, or cannot: as with the mic itself, the phone takes over. */
    private fun toPhone(r: Run) {
        if (run !== r || r.socket == null) return
        Diag.log("mic", "test: the computer did not answer")
        r.socket = null
        r.ready = false
        if (r.stopped) finish(r) else phone(r)
    }

    private fun phone(r: Run) {
        scope.launch {
            val (pack, note) = PhoneSpeech.check(ctx, graph.settings.flow.first().speechLanguage)
            if (run !== r || r.stopped) return@launch
            if (note != null || Build.VERSION.SDK_INT < 31) { giveUp(note ?: MicNote.NoRecogniser); return@launch }
            Diag.log("mic", "test: this phone listens")
            r.since = mono()
            _ui.value = _ui.value.copy(by = MicRoute.PHONE)
            r.phone = PhoneRecogniser(
                ctx, pack.language, r.backlog, ::now,
                onCapture = { if (it) r.capture?.start() else r.capture?.stop() },
                onSegment = { s -> heard(r, s.text, s.final) },
                onLevel = { level ->
                    if (run === r && !r.stopped) { if (r.gate.isSpeech(level) && r.spokeAt == null) r.spokeAt = mono(); show(r, level) }
                },
                onStopped = { giveUp(it) },
            ).also { it.start(r.from) }
        }
    }

    private fun giveUp(note: MicNote) {
        graph.session.micNote(note)
        stop()
    }

    private companion object {
        /** The computer ends a test after a minute too (MIC_TEST_MS in server/src/net/mic-test.ts). */
        const val MAX_MS = 60_000L
        const val PAUSE_CHUNKS = 15
        const val LAST_WORDS_MS = 4000L
    }
}
