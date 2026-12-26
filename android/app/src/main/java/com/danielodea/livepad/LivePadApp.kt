package com.danielodea.livepad

import android.app.Application
import com.danielodea.livepad.data.CarryOver
import com.danielodea.livepad.data.DesignLibrary
import com.danielodea.livepad.data.DesignStore
import com.danielodea.livepad.data.DesignThumbs
import com.danielodea.livepad.data.LocalRender
import com.danielodea.livepad.data.Settings
import com.danielodea.livepad.diag.Diag
import com.danielodea.livepad.net.LivePadClient
import com.danielodea.livepad.net.Syncer
import com.danielodea.livepad.ui.ImageLoader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** Holds the app-wide objects (one connection, one session model) shared by the UI and the mic service. */
class LivePadApp : Application() {
    lateinit var graph: AppGraph
        private set

    override fun onCreate() {
        super.onCreate()
        Diag.start(this)
        graph = AppGraph(this)
        graph.scope.launch { graph.client.conn.collect { Diag.log("conn", it.name) } }
        graph.scope.launch { graph.session.needs.collect { Diag.log("needs", it.name) } }
        graph.scope.launch { graph.session.notices.collect { Diag.log("notice", it) } }
    }
}

class AppGraph(app: Application) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val settings = Settings(app)
    val client = LivePadClient(scope)
    /** Every design on this phone (data/DesignStore.kt). */
    val store = DesignStore(java.io.File(app.filesDir, "designs"))
    val dateTitle: (Long) -> String = { t ->
        val locale = app.resources.configuration.locales[0]
        java.text.SimpleDateFormat(android.text.format.DateFormat.getBestDateTimePattern(locale, "dMMMjmm"), locale).format(java.util.Date(t))
    }
    val library = DesignLibrary(store, dateTitle)
    val syncer = Syncer(scope, client.http, library) { Diag.log("sync", it) }
    val localRender = LocalRender { id, path -> store.file(id, path) }
    val thumbs = DesignThumbs(scope, library, localRender)
    val session = SessionController(scope, client, settings, library, syncer, { CarryOver(app.filesDir, store).run(dateTitle).also { Diag.log("carry over", it.toString()) } }, dateTitle)
    val images = ImageLoader(client.http)
    val api = com.danielodea.livepad.net.Api(client.http) { client.address ?: session.pairing }

    /** Where the newest version is named. Debug builds may ask a test server instead: `--es lp.version_url <url>` on launch. */
    var updates = com.danielodea.livepad.net.Updates(client.http)

    init {
        api.local = com.danielodea.livepad.data.LocalBackend(session, localRender)
        images.local = { url -> com.danielodea.livepad.data.LocalBackend.thumb(url, session, localRender) }
    }

    /** What the canvas chrome can ask for: feature screens, share, import, underlay opacity. */
    val actions = com.danielodea.livepad.ui.FeatureActions(this)

    val hand = com.danielodea.livepad.ui.PictureHand(session)
    val micTest = com.danielodea.livepad.audio.MicTest(app, this, scope)
    val incoming = com.danielodea.livepad.ui.share.Incoming(this, app, scope)
    val sayer = com.danielodea.livepad.ui.Sayer(scope)
    val commands = com.danielodea.livepad.ui.Commands(app, scope, library, session, syncer, sayer)

    val review = com.danielodea.livepad.review.ReviewDesk(app, this, scope)

    /** The live canvas, for view-only actions (fit). Set by the canvas screen. */
    var canvasView: com.danielodea.livepad.ui.InkCanvasView? = null
}
