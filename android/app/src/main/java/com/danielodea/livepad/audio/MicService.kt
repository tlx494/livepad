package com.danielodea.livepad.audio

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import androidx.core.content.ContextCompat
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.LivePadApp
import com.danielodea.livepad.R
import com.danielodea.livepad.core.AudioBacklog
import com.danielodea.livepad.core.AudioChunk
import com.danielodea.livepad.core.AudioFrame
import com.danielodea.livepad.core.MicHint
import com.danielodea.livepad.core.MicMonitor
import com.danielodea.livepad.core.MicMove
import com.danielodea.livepad.core.MicNote
import com.danielodea.livepad.core.MicRoute
import com.danielodea.livepad.core.MicSwitch
import com.danielodea.livepad.diag.Diag
import com.danielodea.livepad.protocol.MicState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * Foreground service (type microphone) while the mic is on. It records; [MicSwitch] says who listens:
 * - the computer, while it is connected and has speech-to-text: 16 kHz mono PCM16 in ~100 ms `LPA1` frames stamped
 *   with the session time of their first sample (AudioRecord.getTimestamp, monotonic);
 * - else this phone: Android's on-device recogniser ([PhoneRecogniser]), whose lines go into the session, and to the
 *   computer once it is there (`transcript.add`).
 * The last minute of sound is kept ([AudioBacklog]), so the next listener starts where the last one stopped.
 * Everything but the recording itself runs on the main thread.
 */
class MicService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val graph: AppGraph get() = (application as LivePadApp).graph
    private val capture by lazy { MicCapture(this, graph.client::sessionTime, ::onChunk) }

    private val switch = MicSwitch()
    private val backlog = AudioBacklog()
    private val monitor = MicMonitor(windowMs = 15_000)
    private var phone: PhoneRecogniser? = null
    /** The language the phone can listen in, once known; [phoneNote] why it cannot. */
    private var language: String? = null
    private var phoneNote: MicNote? = null
    private var on = false
    private var seq = 0L
    private var lastLevelSent = 0L
    private var giveUpJob: Job? = null

    /** A move to the phone made before it was known whether it can: carried out, or not, when it is. */
    private var pending: MicMove? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            stopSelf()
            return START_NOT_STICKY
        }
        startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        if (!on) begin()
        return START_NOT_STICKY
    }

    private fun now(): Long = graph.client.sessionTime(graph.client.mono())

    private fun begin() {
        on = true
        val session = graph.session
        startCapture()
        scope.launch { session.micEnded.collect(::giveUp) }
        scope.launch { session.state.map(MicSwitch::computerLineEnd).distinctUntilChanged().collect { it?.let(switch::onComputerLine) } }
        val ready = session.micRoute.value == MicRoute.COMPUTER
        val first = switch.start(ready, now())
        Diag.log("mic", "on: the ${first.to} listens")
        carryOut(first)
        scope.launch {
            // known before it is needed, so a computer that drops costs no time
            val (pack, note) = PhoneSpeech.check(this@MicService, graph.settings.flow.first().speechLanguage)
            language = pack.language.takeIf { note == null && Build.VERSION.SDK_INT >= 31 }
            phoneNote = note ?: if (Build.VERSION.SDK_INT < 31) MicNote.NoRecogniser else null
            if (phoneNote != null) Diag.log("mic", "this phone cannot listen by itself: $phoneNote")
            val wanted = pending
            switch.onPhone(language != null, now())?.let(::carryOut)
            when {
                wanted == null -> Unit
                language != null -> carryOut(wanted)
                session.computerListens -> { switch.start(true, now()); carryOut(MicMove(MicRoute.COMPUTER, wanted.fromT)) }
                else -> giveUp(phoneNote ?: MicNote.NoRecogniser)
            }
        }
        scope.launch {
            session.micRoute.collect { route ->
                val there = route == MicRoute.COMPUTER
                if (there) { giveUpJob?.cancel(); giveUpJob = null }
                val before = switch.listener
                val move = switch.onComputer(there, now())
                if (move != null) carryOut(move)
                else if (there && before == MicRoute.PHONE) Diag.log("mic", "computer is back: it listens from the next pause")
                else if (!there && switch.listener == MicRoute.COMPUTER) waitForComputer()
            }
        }
    }

    /** The computer is gone and this phone cannot listen: its sound is kept for a moment, then the mic goes off and says why. */
    private fun waitForComputer() {
        if (giveUpJob != null) return
        Diag.log("mic", "computer gone, the phone cannot listen: waiting for it")
        giveUpJob = scope.launch {
            delay(OFFLINE_GRACE_MS)
            giveUp(phoneNote ?: MicNote.NoRecogniser)
        }
    }

    private fun carryOut(move: MicMove) {
        val session = graph.session
        Diag.log("mic", "the ${move.to} listens, from ${now() - move.fromT} ms ago")
        giveUpJob?.cancel(); giveUpJob = null
        pending = null
        if (Build.VERSION.SDK_INT >= 31) phone?.finish()
        phone = null
        session.micHeardBy(move.to)
        when (move.to) {
            MicRoute.COMPUTER -> {
                startCapture()
                session.micOnComputer()
                backlog.from(move.fromT).forEach(::toComputer)
            }
            MicRoute.PHONE -> {
                val lang = language
                if (lang == null) { pending = move; return }
                if (Build.VERSION.SDK_INT < 31) return
                phone = PhoneRecogniser(
                    applicationContext, lang, backlog, ::now,
                    onCapture = { if (it) startCapture() else stopCapture() },
                    onSegment = session::phoneSegment,
                    onLevel = { level ->
                        session.mic.value = session.mic.value.copy(level = level, hint = MicHint.NONE)
                        val t = now()
                        switch.onAudio(t, t, level)?.let(::carryOut)
                    },
                    onStopped = { note ->
                        phone = null
                        switch.onPhone(false, now())
                        if (session.computerListens) carryOut(switch.start(true, now())) else giveUp(note)
                    },
                ).also { it.start(move.fromT) }
            }
        }
    }

    private fun toComputer(c: AudioChunk) {
        graph.client.sendAudio(AudioFrame.encode(c.t0, seq++, c.pcm, c.pcm.size))
    }

    private fun onChunk(c: AudioChunk) {
        val session = graph.session
        if (!on || !session.mic.value.on) return
        val mono = SystemClock.uptimeMillis()
        session.mic.value = session.mic.value.copy(level = c.level, hint = monitor.onLevel(c.level, mono))
        backlog.add(c)
        when (switch.listener) {
            MicRoute.COMPUTER -> {
                toComputer(c)
                if (mono - lastLevelSent > 1000) {
                    lastLevelSent = mono
                    graph.client.sendNow(MicState(true, Math.round(c.level * 1000) / 1000.0))
                }
            }
            MicRoute.PHONE -> if (Build.VERSION.SDK_INT >= 31) phone?.feed(c)
        }
        switch.onAudio(c.t0, c.t1, c.level)?.let(::carryOut)
    }

    override fun onDestroy() {
        Diag.log("mic", "off")
        on = false
        scope.cancel()
        stopCapture()
        if (Build.VERSION.SDK_INT >= 31) phone?.finish()
        phone = null
        val mic = graph.session.mic
        mic.value = mic.value.copy(level = 0.0)
        super.onDestroy()
    }

    /** The mic goes off by itself and its button says why. */
    private fun giveUp(note: MicNote) {
        graph.session.micChanged(false, note)
        stopSelf()
    }

    private fun notification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.mic_channel), NotificationManager.IMPORTANCE_LOW),
        )
        return Notification.Builder(this, CHANNEL)
            .setContentTitle(getString(R.string.mic_notification_title))
            .setContentText(getString(R.string.mic_notification_text))
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .build()
    }

    private fun startCapture() {
        if (capture.start()) monitor.reset()
    }

    private fun stopCapture() = capture.stop()

    companion object {
        private const val CHANNEL = "mic"
        private const val NOTIFICATION_ID = 7
        private const val ACTION_STOP = "stop"
        private const val OFFLINE_GRACE_MS = 10_000L

        fun start(ctx: Context) = ContextCompat.startForegroundService(ctx, Intent(ctx, MicService::class.java))
        fun stop(ctx: Context) = ctx.stopService(Intent(ctx, MicService::class.java))
    }
}
