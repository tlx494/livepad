package com.danielodea.livepad.diag

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.View
import java.io.File

/**
 * What the canvas really shows after a stroke, as the GPU drew it: LivePad's own canvas rectangle, copied from
 * its own window into `files/diag/canvas-<0..5>.png`. Debug builds only. The saved points looked perfect while
 * the screen was full of glitches (2026-12-12), so points alone cannot show a drawing fault.
 */
class CanvasSnapshot(private val view: View) {
    private val main = Handler(Looper.getMainLooper())
    private val take = Runnable { take() }

    /** A moment after the last stroke, so it never competes with drawing. */
    fun later() {
        if (Diag.dir == null) return
        main.removeCallbacks(take)
        main.postDelayed(take, DELAY_MS)
    }

    private fun take() {
        val window = activity(view.context)?.window ?: return
        if (!view.isAttachedToWindow || view.width == 0 || view.height == 0) return
        val at = IntArray(2).also { view.getLocationInWindow(it) }
        val bmp = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        val src = Rect(at[0], at[1], at[0] + view.width, at[1] + view.height)
        runCatching {
            PixelCopy.request(window, src, bmp, { result ->
                if (result == PixelCopy.SUCCESS) {
                    val n = next++ % KEEP
                    Diag.background { dir -> File(dir, "canvas-$n.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) } }
                    Diag.log("snapshot", "canvas-$n.png")
                } else Diag.log("snapshot", "failed, code $result")
            }, main)
        }
    }

    private fun activity(c: Context): Activity? {
        var x: Context? = c
        while (x is ContextWrapper) { if (x is Activity) return x; x = x.baseContext }
        return null
    }

    private companion object {
        const val DELAY_MS = 900L
        const val KEEP = 6
        var next = 0
    }
}
