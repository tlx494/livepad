package com.danielodea.livepad.diag

import android.app.Application
import android.content.pm.ApplicationInfo
import android.os.Build
import android.util.Log
import com.danielodea.livepad.BuildConfig
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

/**
 * LivePad's own log, kept in the app's private storage (`files/diag/log.txt`, one older file beside it) so a
 * problem on the phone can be read later with tools/phone-diag.sh. Debug builds only; it holds nothing from
 * outside LivePad and is never sent anywhere.
 */
object Diag {
    private const val MAX_BYTES = 512 * 1024L
    private const val TAG = "LivePadDiag"
    private val io = Executors.newSingleThreadExecutor()
    private val stamp = SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.ROOT)

    @Volatile var dir: File? = null
        private set

    fun start(app: Application) {
        if (!BuildConfig.DEBUG || app.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0) return
        dir = File(app.filesDir, "diag").apply { mkdirs() }
        val version = runCatching { app.packageManager.getPackageInfo(app.packageName, 0).versionName }.getOrNull()
        log("start", "LivePad $version on ${Build.MODEL}, Android ${Build.VERSION.SDK_INT}")
        val before = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            runCatching { write("crash", "${t.name}\n${Log.getStackTraceString(e)}", Date()) }
            before?.uncaughtException(t, e)
        }
    }

    fun log(tag: String, text: String) {
        if (dir == null) return
        val at = Date()
        io.execute { runCatching { write(tag, text, at) } }
    }

    /** Work that belongs to the diagnostics and must not run on the main thread. */
    fun background(work: (File) -> Unit) {
        val d = dir ?: return
        io.execute { runCatching { work(d) }.onFailure { Log.w(TAG, "diagnostics: ${it.message}") } }
    }

    @Synchronized private fun write(tag: String, text: String, at: Date) {
        val f = File(dir ?: return, "log.txt")
        if (f.length() > MAX_BYTES) f.renameTo(File(f.path + ".1"))
        f.appendText("${stamp.format(at)} $tag $text\n")
    }
}
