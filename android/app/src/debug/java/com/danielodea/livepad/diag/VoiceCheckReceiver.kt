package com.danielodea.livepad.diag

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.danielodea.livepad.LivePadApp
import com.danielodea.livepad.MicUi
import com.danielodea.livepad.protocol.Segment
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.sin

/**
 * A voice without a microphone, for pictures and measurements: the mic shows as on and its level follows a made-up
 * voice, ten times a second as the real one does. No sound is taken and nothing is sent.
 * `adb shell am broadcast -n com.danielodea.livepad/.diag.VoiceCheckReceiver --es kind speech|loud|silent|off [--es words "..."]`
 */
class VoiceCheckReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val graph = (context.applicationContext as LivePadApp).graph
        val kind = intent.getStringExtra("kind") ?: "speech"
        job?.cancel()
        if (kind == "off") { graph.session.mic.value = MicUi(); return }
        intent.getStringExtra("words")?.let {
            val t = graph.client.sessionTime(graph.client.mono())
            graph.session.phoneSegment(Segment("seg_check", it, final = false, src = "phone", t0 = t, t1 = t))
        }
        job = graph.scope.launch {
            var t = 0.0
            while (true) {
                graph.session.mic.value = MicUi(on = true, level = level(kind, t))
                delay(100)
                t += 0.1
            }
        }
    }

    /** RMS 0..1 at [t] s: words of a third of a second with a breath every three seconds. */
    private fun level(kind: String, t: Double): Double = when (kind) {
        "silent" -> 0.003
        "loud" -> 0.16 + 0.08 * abs(sin(t * 9))
        else -> if (t % 3.2 > 2.5) 0.004 else 0.02 + 0.09 * abs(sin(t * 9.4)) * abs(sin(t * 2.1 + 0.6))
    }

    private companion object { var job: Job? = null }
}
