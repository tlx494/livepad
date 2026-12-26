package com.danielodea.livepad

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.MotionEvent
import com.danielodea.livepad.net.Updates
import com.danielodea.livepad.core.SPen
import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.net.LocalNetwork
import com.danielodea.livepad.review.Showing
import kotlinx.coroutines.launch
import androidx.activity.ComponentActivity
import androidx.core.content.IntentCompat
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import com.danielodea.livepad.data.AppSettings
import com.danielodea.livepad.data.ThemeMode
import com.danielodea.livepad.ui.CanvasScreen
import com.danielodea.livepad.ui.theme.LivePadTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val graph = (application as LivePadApp).graph
        if (savedInstanceState == null) handle(intent)
        if (BuildConfig.DEBUG) intent.getStringExtra("lp.version_url")?.let { graph.updates = Updates(graph.client.http, it) }
        setContent {
            val settings by graph.settings.flow.collectAsState(initial = null as AppSettings?)
            LivePadTheme(settings?.theme ?: ThemeMode.SYSTEM) {
                val s = settings ?: return@LivePadTheme
                val pairing = s.pairing
                // paired before Android 17, or from the camera app: ask here, then connect again
                val askNetwork = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
                    if (ok && pairing != null) graph.session.connect(pairing)
                }
                LaunchedEffect(pairing) {
                    if (pairing != null) {
                        graph.session.connect(pairing)
                        if (LocalNetwork.mustAsk(this@MainActivity)) askNetwork.launch(LocalNetwork.PERMISSION)
                    } else {
                        graph.session.disconnect()
                    }
                }
                // round 2 (P): the page comes first; pairing is in the menu and in the options area
                CanvasScreen(graph, s)
            }
        }
    }

    override fun onUserInteraction() {
        super.onUserInteraction()
        (application as LivePadApp).graph.session.touched()
    }

    override fun onStart() {
        super.onStart()
        (application as LivePadApp).graph.session.presence(true)
    }

    override fun onResume() {
        super.onResume()
        (application as LivePadApp).graph.review.inFront(true)
    }

    override fun onPause() {
        (application as LivePadApp).graph.review.inFront(false)
        super.onPause()
    }

    override fun onStop() {
        (application as LivePadApp).graph.session.presence(false)
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    /** A pairing link, a picture shared to LivePad, or the "New design" shortcut. */
    private fun handle(intent: Intent?) {
        val graph = (application as LivePadApp).graph
        when (intent?.action) {
            Showing.ACTION -> Showing.from(intent)?.let { graph.review.open(it) }
            NEW_DESIGN -> { graph.actions.close(); graph.scope.launch { graph.session.newDesign() } }
            Intent.ACTION_SEND -> graph.incoming.share(listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)))
            Intent.ACTION_SEND_MULTIPLE -> graph.incoming.share(IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty())
            else -> handlePairLink(intent)
        }
    }

    /** `livepad://pair?..` from the computer's code, read by the camera app. A web page can open one too, so the pairing screen asks first. */
    private fun handlePairLink(intent: Intent?) {
        val link = Pairing.parse(intent?.data?.toString() ?: return) ?: return
        (application as LivePadApp).graph.actions.openPairing(link)
    }

    private companion object { const val NEW_DESIGN = "com.danielodea.livepad.NEW_DESIGN" }

    /** Samsung numbers a touch differently while the pen's button is held; from here on it is an ordinary one. */
    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        val action = SPen.action(ev.actionMasked) ?: return super.dispatchTouchEvent(ev)
        val plain = MotionEvent.obtain(ev).apply { setAction(action) }
        return try { super.dispatchTouchEvent(plain) } finally { plain.recycle() }
    }
}
