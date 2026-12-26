package com.danielodea.livepad.diag

import android.util.Log
import com.danielodea.livepad.BuildConfig

/**
 * Logcat wrapper: completely silent in release builds so words, drawings and tokens can never reach logcat.
 * Even in debug builds, query tokens are redacted.
 */
object LpLog {
    private val tokenParam = Regex("([?&]token=)[^&\\s]+", RegexOption.IGNORE_CASE)

    fun redact(text: String): String = tokenParam.replace(text, "$1[redacted]")

    fun i(tag: String, msg: String) {
        if (BuildConfig.DEBUG) Log.i(tag, redact(msg))
    }

    fun w(tag: String, msg: String) {
        if (BuildConfig.DEBUG) Log.w(tag, redact(msg))
    }
}
