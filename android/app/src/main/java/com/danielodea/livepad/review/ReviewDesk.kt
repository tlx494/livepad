package com.danielodea.livepad.review

import android.Manifest
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.danielodea.livepad.AppGraph
import com.danielodea.livepad.BuildConfig
import com.danielodea.livepad.MainActivity
import com.danielodea.livepad.R
import com.danielodea.livepad.core.PhoneNow
import com.danielodea.livepad.core.ShowHow
import com.danielodea.livepad.core.ShowRule
import com.danielodea.livepad.diag.Diag
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Calendar

/** A set of pictures the computer wants him to see. [page]: the one to start at, unless he has dealt with it. */
data class Showing(val setId: String, val sessionId: String, val page: String?, val count: Int) {
    fun into(i: Intent): Intent = i.putExtra(SET, setId).putExtra(SESSION, sessionId).putExtra(PAGE, page).putExtra(COUNT, count)

    companion object {
        const val ACTION = "com.danielodea.livepad.SHOW"
        private const val SET = "set"
        private const val SESSION = "session"
        private const val PAGE = "page"
        private const val COUNT = "count"
        private val id = Regex("[a-z0-9_]{3,40}")

        /** From a push or a notification. Anything on the phone can send one, so only plain ids pass. */
        fun from(i: Intent?): Showing? {
            if (i?.action != ACTION) return null
            val set = i.getStringExtra(SET)?.takeIf(id::matches) ?: return null
            val session = i.getStringExtra(SESSION)?.takeIf(id::matches) ?: return null
            return Showing(set, session, i.getStringExtra(PAGE)?.takeIf(id::matches), i.getIntExtra(COUNT, 1).coerceIn(1, 99))
        }
    }
}

/**
 * Round 7: pictures the AI put up. They come over the socket or as a push ([ShowReceiver]); core/ShowRule says
 * whether they open now, wait for his pen, light the locked phone or stay a notification.
 */
class ReviewDesk(private val app: Context, private val graph: AppGraph, private val scope: CoroutineScope) {
    /** Came while he was drawing or talking: a chip, until he taps it or has been still for a while. */
    private val _waiting = MutableStateFlow<Showing?>(null)
    val waiting: StateFlow<Showing?> = _waiting

    /** LivePad is on the screen (MainActivity). */
    private val front = MutableStateFlow(false)
    private var still: Job? = null
    private var opening: Job? = null

    init {
        scope.launch { graph.session.reviews.collect { m -> arrived(Showing(m.setId, m.sessionId, m.pageId, m.count)) } }
    }

    fun inFront(on: Boolean) { front.value = on }

    fun now(): PhoneNow {
        val power = app.getSystemService(PowerManager::class.java)
        val audio = app.getSystemService(AudioManager::class.java)
        val nm = app.getSystemService(NotificationManager::class.java)
        return PhoneNow(
            inFront = front.value,
            busy = graph.session.busy,
            inCall = audio.mode != AudioManager.MODE_NORMAL,
            locked = !power.isInteractive || app.getSystemService(KeyguardManager::class.java).isKeyguardLocked,
            doNotDisturb = nm.currentInterruptionFilter.let { it != NotificationManager.INTERRUPTION_FILTER_ALL && it != NotificationManager.INTERRUPTION_FILTER_UNKNOWN },
            hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY),
            mayAppear = mayAppear(app),
            mayLight = mayNotify(app) && mayLight(app),
        )
    }

    /** Pictures came. Returns once it is clear what becomes of them and the computer has been told. */
    suspend fun arrived(s: Showing) {
        val now = now()
        // one more picture in the set he is looking at: its chip is in the lane (SessionController.pendingRef)
        if (now.inFront && !now.locked && s.page != null && graph.session.id == s.sessionId && graph.session.pendingRef.value == s.page) {
            opening?.cancel()
            opening = scope.launch {
                graph.session.state.first { it?.currentPageId == s.page }
                answer(s.setId, "opened")
            }
            return answer(s.setId, ShowHow.WAIT.answer!!)
        }
        val how = ShowRule.decide(now)
        Diag.log("review", "${s.setId} (${s.count}): $how, $now")
        when (how) {
            ShowHow.OPEN -> if (now.inFront) open(s) else launchApp(s)
            ShowHow.WAIT -> { _waiting.value = s; openWhenStill() }
            ShowHow.LIGHT, ShowHow.NOTICE, ShowHow.QUIET -> post(s, how)
        }
        // the app may be on its way up: "opened" is said when the pictures are on screen
        how.answer?.let { answer(s.setId, it) }
    }

    /** The chip, or a notification. */
    fun openWaiting() { _waiting.value?.let(::open) }

    private fun openWhenStill() {
        still?.cancel()
        still = scope.launch {
            while (_waiting.value != null) {
                delay(500)
                if (front.value && graph.session.stillFor >= ShowRule.STILL_MS && graph.actions.open.value == null) openWaiting()
            }
        }
    }

    /** On screen now. The computer is told once they are. */
    fun open(s: Showing) {
        _waiting.value = null
        opening?.cancel()
        opening = scope.launch {
            app.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION)
            graph.actions.close()
            if (!graph.session.openReview(s.sessionId, s.setId, s.page)) { Diag.log("review", "${s.setId}: the computer did not bring it"); return@launch }
            // behind the lock or another app it is not in front of him yet
            withTimeoutOrNull(60_000) { front.first { it } } ?: return@launch
            answer(s.setId, "opened")
        }
    }

    private fun launchApp(s: Showing) {
        val i = appIntent(s).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { app.startActivity(i) }.onFailure { Diag.log("review", "could not come up: ${it.javaClass.simpleName}") }
        scope.launch {
            // Android says nothing when it refuses, so a notification stands in
            if (withTimeoutOrNull(LAUNCH_MS) { front.first { it } } == null) { post(s, ShowHow.NOTICE); answer(s.setId, ShowHow.NOTICE.answer!!) }
        }
    }

    private suspend fun answer(setId: String, how: String) {
        val p = graph.settings.flow.first().pairing ?: return
        if (!graph.api.reviewAnswer(p, setId, how)) Diag.log("review", "$setId: the computer did not hear \"$how\"")
    }

    private fun appIntent(s: Showing) = s.into(Intent(app, MainActivity::class.java).setAction(Showing.ACTION))

    private fun post(s: Showing, how: ShowHow) {
        val nm = app.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(LOUD, app.getString(R.string.review_channel), NotificationManager.IMPORTANCE_HIGH))
        nm.createNotificationChannel(NotificationChannel(SOFT, app.getString(R.string.review_channel_quiet), NotificationManager.IMPORTANCE_LOW))
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val b = Notification.Builder(app, if (how == ShowHow.QUIET) SOFT else LOUD)
            .setSmallIcon(R.drawable.ic_image)
            .setContentTitle(app.resources.getQuantityString(R.plurals.review_come, s.count, s.count))
            .setContentText(app.getString(R.string.review_come_text))
            .setContentIntent(PendingIntent.getActivity(app, s.setId.hashCode(), appIntent(s).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags))
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_RECOMMENDATION)
        if (how == ShowHow.LIGHT) {
            val cover = s.into(Intent(app, ShowActivity::class.java).setAction(Showing.ACTION)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            b.setFullScreenIntent(PendingIntent.getActivity(app, s.setId.hashCode(), cover, flags), true)
        }
        if (!mayNotify(app)) { Diag.log("review", "notifications are off"); return }
        // One at a time, and the older one gone first: Android groups a second one, makes it silent, and a silent
        // one never lights the phone (seen on Android 16). The older set is still in the gallery.
        nm.cancel(NOTIFICATION)
        nm.notify(NOTIFICATION, b.build())
    }

    companion object {
        private const val LOUD = "review"
        private const val SOFT = "review_quiet"
        private const val NOTIFICATION = 21
        private const val LAUNCH_MS = 3000L

        /** Auto-open over other apps / locked screen is only wired in debug builds (the review loop). */
        fun supportsAutoOpen(): Boolean = BuildConfig.DEBUG

        /** "Appear on top": without it Android does not let an app come up by itself. */
        fun mayAppear(c: Context) = supportsAutoOpen() && Settings.canDrawOverlays(c)
        fun mayNotify(c: Context) = Build.VERSION.SDK_INT < 33 || c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        fun mayLight(c: Context) = supportsAutoOpen() && (Build.VERSION.SDK_INT < 34 || c.getSystemService(NotificationManager::class.java).canUseFullScreenIntent())

        /** The system page for the first of these that is off, or null. Notifications are asked for with their own dialog. */
        fun nextSetting(c: Context): Intent? {
            if (!supportsAutoOpen()) return null
            val me = Uri.fromParts("package", c.packageName, null)
            return when {
                !mayAppear(c) -> Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, me)
                Build.VERSION.SDK_INT >= 34 && !mayLight(c) -> Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, me)
                else -> null
            }
        }
    }
}
