package com.danielodea.livepad.diag

import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ColorSpace
import android.graphics.HardwareRenderer
import android.graphics.Matrix
import android.graphics.PixelFormat
import android.graphics.RenderNode
import android.hardware.HardwareBuffer
import android.media.ImageReader
import android.util.Log
import androidx.ink.strokes.Stroke
import android.graphics.Canvas
import com.danielodea.livepad.data.DesignStore
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.ui.FinishedInk
import com.danielodea.livepad.ui.InkGeometry
import java.io.File
import kotlin.concurrent.thread

/**
 * Draws the saved page on the phone's own GPU, off screen, once with each ink renderer, and writes
 * `files/diag/render-<mesh|path>-<scale>.png`. Shows nothing on the phone. Run by tools/phone-diag.sh:
 * `adb shell am broadcast -n com.danielodea.livepad/.diag.RenderCheckReceiver`
 */
class RenderCheckReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val done = goAsync()
        thread(name = "livepad-render-check") {
            try {
                val state = DesignStore(File(context.filesDir, "designs")).let { store -> store.note("open")?.let { store.get(it) } }?.state
                val dir = File(context.filesDir, "diag").apply { mkdirs() }
                if (state == null) Log.w(TAG, "no saved session") else for (scale in listOf(1.05f, 3f)) {
                    render(state, mesh = true, scale = scale, out = File(dir, "render-mesh-$scale.png"))
                    render(state, mesh = false, scale = scale, out = File(dir, "render-path-$scale.png"))
                }
                // how long a redraw takes when the page holds many strokes
                if (state != null) render(state, mesh = false, scale = 1.05f, out = null, copies = 15)
            } catch (e: Exception) {
                Log.e(TAG, "render check failed", e)
            } finally {
                done.finish()
            }
        }
    }

    @SuppressLint("WrongConstant")
    private fun render(state: SessionState, mesh: Boolean, scale: Float, out: File?, copies: Int = 1) {
        val page = state.pages.first { it.id == state.currentPageId }
        val w = (1000 * scale).toInt()
        val h = (1000 / page.aspect * scale).toInt()
        val strokes = state.strokes.filter { it.pageId == page.id }.mapNotNull { InkGeometry.build(it) }
            .let { one -> List(copies) { one }.flatten() }
        val m = Matrix().apply { setScale(scale, scale) }
        val draws: List<(Canvas) -> Unit> = if (mesh) {
            val r = InkGeometry.meshRenderer()
            strokes.map { s: Stroke -> { c: Canvas -> r.draw(c, s, m) } }
        } else strokes.map { s: Stroke -> FinishedInk(s)::draw }
        val reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2,
            HardwareBuffer.USAGE_GPU_COLOR_OUTPUT or HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE)
        val node = RenderNode("check").apply { setPosition(0, 0, w, h) }
        val hw = HardwareRenderer().apply { setContentRoot(node); setSurface(reader.surface); start() }
        try {
            val ms = ArrayList<Long>()
            // twice: the second frame reuses the cached meshes, as the canvas does on every redraw
            repeat(if (copies > 1) 8 else 2) {
                val t = System.nanoTime()
                val c = node.beginRecording()
                c.drawColor(android.graphics.Color.WHITE)
                c.concat(m)
                for (d in draws) d(c)
                node.endRecording()
                hw.createRenderRequest().setWaitForPresent(true).syncAndDraw()
                ms += (System.nanoTime() - t) / 1_000_000
                Thread.sleep(if (copies > 1) 20 else 150)
                if (copies > 1) reader.acquireLatestImage()?.close()
            }
            if (out != null) reader.acquireLatestImage()?.use { img ->
                val buf = img.hardwareBuffer ?: return
                val hard = Bitmap.wrapHardwareBuffer(buf, ColorSpace.get(ColorSpace.Named.SRGB)) ?: return
                val soft = hard.copy(Bitmap.Config.ARGB_8888, false)
                out.outputStream().use { soft.compress(Bitmap.CompressFormat.PNG, 100, it) }
                buf.close()
            }
            Log.i(TAG, "${out?.name ?: "speed"}: ${strokes.size} strokes, frames $ms ms")
        } finally {
            hw.stop(); hw.destroy(); reader.close()
        }
    }

    private companion object { const val TAG = "LivePadDiag" }
}
