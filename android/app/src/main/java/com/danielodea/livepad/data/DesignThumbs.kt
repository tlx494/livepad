package com.danielodea.livepad.data

import android.graphics.Bitmap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream

/** Draws the gallery's pictures of designs that changed, newest first, one at a time, while the gallery shows the old ones. */
class DesignThumbs(private val scope: CoroutineScope, private val library: DesignLibrary, private val render: LocalRender) {
    private var job: Job? = null

    fun refresh() {
        if (job?.isActive == true) return
        job = scope.launch(Dispatchers.Default) {
            // what changed while this ran is found by going round again
            while (true) {
                val stale = library.metas().sortedByDescending { it.changedAt }.filter { !library.thumbIsFresh(it.id) }
                if (stale.isEmpty()) return@launch
                var drawn = 0
                for (m in stale) runCatching {
                    val d = library.design(m.id) ?: return@runCatching
                    val bmp = render.render(d.state, d.state.currentPageId, "all", LONG) ?: return@runCatching
                    library.putThumb(m.id, ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.JPEG, 85, it) }.toByteArray())
                    bmp.recycle()
                    drawn++
                }
                if (drawn == 0) return@launch
            }
        }
    }

    private companion object { const val LONG = 640 }
}
