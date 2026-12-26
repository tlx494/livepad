package com.danielodea.livepad.audio

import android.content.Context
import android.content.pm.ApplicationInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTimestamp
import android.media.MediaRecorder
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.danielodea.livepad.core.AudioChunk
import com.danielodea.livepad.core.AudioFrame
import com.danielodea.livepad.diag.Diag
import com.danielodea.livepad.diag.LpLog
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.concurrent.thread
import kotlin.math.max

/** Mic capture settings in one place (docs/research-voice-timing.md may change them). */
object MicConfig {
    const val AUDIO_SOURCE = MediaRecorder.AudioSource.VOICE_RECOGNITION
    const val NOISE_SUPPRESSOR = false
    const val AUTOMATIC_GAIN_CONTROL = false
}

/** Records in chunks of about 100 ms, for the mic ([MicService]) and for its test ([MicTest]). [onChunk] runs on the main thread. */
class MicCapture(private val ctx: Context, private val sessionTime: (Long) -> Long, private val onChunk: (AudioChunk) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var running = false
    private var worker: Thread? = null
    private val testSoundAt = intArrayOf(0)

    /** False when it was already recording. The permission is asked for before this. */
    fun start(): Boolean {
        if (running) return false
        running = true
        val file = if (ctx.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) File(ctx.filesDir, TEST_SOUND).takeIf { it.exists() } else null
        worker = thread(name = "livepad-mic") { if (file != null) playTestSound(file) else capture() }
        return true
    }

    fun stop() {
        running = false
        worker?.join(500)
        worker = null
    }

    /**
     * Debug builds: `files/mic-test.pcm` (16 kHz mono PCM16) in place of the mic, at the pace it was said, then
     * silence. The emulator runs without sound, so this is how speech is tried there.
     */
    private fun playTestSound(file: File) {
        val sound = ByteBuffer.wrap(file.readBytes()).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
        Diag.log("mic", "test sound, ${sound.limit() / AudioFrame.SAMPLE_RATE} s")
        var mono = SystemClock.uptimeMillis()
        while (running) {
            val pcm = ShortArray(AudioFrame.SAMPLES_PER_FRAME)
            synchronized(testSoundAt) {
                val at = testSoundAt[0].coerceAtMost(sound.limit())
                val n = minOf(pcm.size, sound.limit() - at)
                for (i in 0 until n) pcm[i] = sound.get(at + i)
                testSoundAt[0] = at + n
            }
            val chunk = AudioChunk(pcm, sessionTime(mono), AudioFrame.level(pcm, pcm.size))
            mono += pcm.size * 1000L / AudioFrame.SAMPLE_RATE
            SystemClock.sleep((mono - SystemClock.uptimeMillis()).coerceAtLeast(0))
            main.post { if (running) onChunk(chunk) }
        }
    }

    @Suppress("MissingPermission") // checked by whoever starts it
    private fun capture() {
        val minBuf = AudioRecord.getMinBufferSize(AudioFrame.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = try {
            AudioRecord(MicConfig.AUDIO_SOURCE, AudioFrame.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, max(minBuf, AudioFrame.SAMPLES_PER_FRAME * 2 * 4))
        } catch (e: Exception) {
            LpLog.w(TAG, "AudioRecord failed: ${e.javaClass.simpleName}")
            Diag.log("mic", "AudioRecord failed: ${e.message}")
            return
        }
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            Diag.log("mic", "AudioRecord not initialised")
            rec.release(); return
        }
        val effects = ArrayList<android.media.audiofx.AudioEffect>()
        if (AutomaticGainControl.isAvailable()) AutomaticGainControl.create(rec.audioSessionId)?.let {
            it.enabled = MicConfig.AUTOMATIC_GAIN_CONTROL; effects += it
        }
        if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(rec.audioSessionId)?.let {
            it.enabled = MicConfig.NOISE_SUPPRESSOR; effects += it
        }
        val buf = ShortArray(AudioFrame.SAMPLES_PER_FRAME)
        val ts = AudioTimestamp()
        var framesRead = 0L
        rec.startRecording()
        try {
            while (running) {
                var n = 0
                while (n < buf.size && running) {
                    val r = rec.read(buf, n, buf.size - n)
                    if (r <= 0) break
                    n += r
                }
                if (n <= 0) continue
                val chunkStart = framesRead
                framesRead += n
                val mono = if (rec.getTimestamp(ts, AudioTimestamp.TIMEBASE_MONOTONIC) == AudioRecord.SUCCESS) {
                    AudioFrame.firstSampleMonoMs(chunkStart, ts.framePosition, ts.nanoTime)
                } else {
                    SystemClock.uptimeMillis() - n * 1000L / AudioFrame.SAMPLE_RATE
                }
                val chunk = AudioChunk(buf.copyOf(n), sessionTime(mono), AudioFrame.level(buf, n))
                main.post { if (running) onChunk(chunk) }
            }
        } finally {
            runCatching { rec.stop() }
            effects.forEach { it.release() }
            rec.release()
        }
    }

    private companion object {
        const val TAG = "MicCapture"
        const val TEST_SOUND = "mic-test.pcm"
    }
}
