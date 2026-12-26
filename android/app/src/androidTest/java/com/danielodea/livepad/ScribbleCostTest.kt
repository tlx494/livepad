package com.danielodea.livepad

import android.graphics.RenderNode
import android.util.Log
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.danielodea.livepad.core.Scribble
import com.danielodea.livepad.ui.handwriting
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * How long Scribble takes per frame (round 8 U), at the phone's density: what the app's own thread does (one step,
 * the path, recording it), and drawing it in software, which is slower than any phone's GPU.
 */
@RunWith(AndroidJUnit4::class)
class ScribbleCostTest {
    private val density = 3.5f
    private val w = (Scribble.WIDTH * density).toInt()
    private val h = (Scribble.HEIGHT * density).toInt()
    private val voice = Scribble().also { v -> repeat(300) { v.step(1f / 60, 0.5f, true) } }
    private val path = Path()
    private val scope = CanvasDrawScope()

    private fun frame(canvas: Canvas) {
        voice.step(1f / 60, 0.5f, true)
        scope.draw(Density(density), LayoutDirection.Ltr, canvas, Size(w.toFloat(), h.toFloat())) { handwriting(voice, path, Color.Black) }
    }

    private fun millis(name: String, one: () -> Unit): Double {
        repeat(200) { one() }
        val all = DoubleArray(300) { val t = System.nanoTime(); one(); (System.nanoTime() - t) / 1e6 }.also { it.sort() }
        Log.i("LivePad", "scribble $name: median %.3f ms, 95 of 100 under %.3f ms, ${voice.size} points".format(all[150], all[285]))
        return all[150]
    }

    @Test fun aFrameLeavesRoomForTheInk() {
        val node = RenderNode("scribble").apply { setPosition(0, 0, w, h) }
        val recorded = millis("recorded") { val c = node.beginRecording(); try { frame(Canvas(c)) } finally { node.endRecording() } }
        val bitmap = Canvas(ImageBitmap(w, h))
        val drawn = millis("drawn in software") { frame(bitmap) }
        // 120 Hz: 8.3 ms a frame for everything
        assertTrue("recorded $recorded ms", recorded < 2.0)
        assertTrue("drawn $drawn ms", drawn < 8.0)
    }
}
