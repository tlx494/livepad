package com.danielodea.livepad.data

import android.graphics.Bitmap
import android.net.Uri
import com.danielodea.livepad.SessionController
import com.danielodea.livepad.net.Api
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Export and page thumbnails done on the phone. */
class LocalBackend(private val session: SessionController, private val render: LocalRender) : Api.LocalBackend {
    override suspend fun exportPng(sessionId: String, pageId: String, layers: String, long: Int): ByteArray? {
        val st = session.state.value?.takeIf { it.id == sessionId } ?: return null
        return withContext(Dispatchers.Default) { render.png(st, pageId, layers, long) }
    }

    override fun pageThumbUrl(sessionId: String, pageId: String): String =
        "lp-local:thumb?s=${Uri.encode(sessionId)}&p=${Uri.encode(pageId)}"

    companion object {
        const val THUMB_LONG = 320

        /** Draws `lp-local:thumb?s=<session>&p=<page>` from the session on screen. */
        fun thumb(url: String, session: SessionController, render: LocalRender): Bitmap? {
            val q = Uri.parse(url.replaceFirst("lp-local:", "lp-local://x/"))
            val st = session.state.value?.takeIf { it.id == q.getQueryParameter("s") } ?: return null
            return render.render(st, q.getQueryParameter("p") ?: return null, "all", THUMB_LONG)
        }
    }
}
