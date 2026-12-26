package com.danielodea.livepad.net

import com.danielodea.livepad.core.AppVersion
import com.danielodea.livepad.core.UpdateRule
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

/** Asks the web page for the newest version: one GET with nothing in it about this phone. Null for any failure. */
class Updates(http: OkHttpClient, private val source: String = UpdateRule.SOURCE) {
    // the paired computer's client, for its rules on addresses; its long waits are not for this
    private val http = http.newBuilder().callTimeout(10, TimeUnit.SECONDS).build()

    suspend fun newest(): AppVersion? = withContext(Dispatchers.IO) {
        runCatching {
            http.newCall(Request.Builder().url(source).build()).execute().use { r ->
                if (r.isSuccessful) UpdateRule.read(r.peekBody(MOST).string()) else null
            }
        }.getOrNull()
    }

    private companion object { const val MOST = 64L * 1024 }
}
