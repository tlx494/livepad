package com.danielodea.livepad.review

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.danielodea.livepad.LivePadApp
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * A push that pictures are up, handed over by the home app on this phone, or by adb. It carries ids and a number
 * and nothing else; the pictures come from the paired computer.
 */
class ShowReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val s = Showing.from(intent) ?: return
        val graph = (context.applicationContext as LivePadApp).graph
        val wait = goAsync()
        graph.scope.launch {
            try {
                withTimeoutOrNull(9000) { graph.review.arrived(s) }
            } finally {
                wait.finish()
            }
        }
    }
}
