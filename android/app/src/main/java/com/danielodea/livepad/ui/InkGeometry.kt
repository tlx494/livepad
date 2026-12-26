package com.danielodea.livepad.ui

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import androidx.ink.brush.Brush
import androidx.ink.brush.InputToolType
import androidx.ink.brush.StockBrushes
import androidx.ink.geometry.outlinesToPath
import androidx.ink.rendering.android.canvas.CanvasStrokeRenderer
import androidx.ink.strokes.MutableStrokeInputBatch
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.Tools
import com.danielodea.livepad.ui.theme.LP
import kotlin.math.max
import androidx.ink.strokes.Stroke as InkStroke

/** Protocol strokes to androidx.ink strokes, and the renderers that draw them. Shared with the debug render check. */
object InkGeometry {
    fun brushFor(tool: String, color: String, width: Double): Brush {
        val rgb = parseRgb(color)
        return if (tool == Tools.HIGHLIGHTER) {
            Brush.createWithColorIntArgb(StockBrushes.highlighter(), (LP.HIGHLIGHTER_ALPHA shl 24) or rgb, width.toFloat(), LP.BRUSH_EPSILON)
        } else {
            Brush.createWithColorIntArgb(StockBrushes.pressurePen(), (0xFF shl 24) or rgb, width.toFloat(), LP.BRUSH_EPSILON)
        }
    }

    private fun parseRgb(hex: String): Int =
        runCatching { hex.removePrefix("#").take(6).toInt(16) }.getOrDefault(0)

    /** Remote or reloaded strokes: rebuild the ink geometry from protocol points. */
    fun build(s: Stroke): InkStroke? {
        if (s.points.isEmpty()) return null
        val batch = MutableStrokeInputBatch()
        val t0 = s.points[0].t
        var last = 0L
        for (p in s.points) {
            val el = max(p.t - t0, last)
            try {
                batch.add(InputToolType.STYLUS, p.x.toFloat(), p.y.toFloat(), el, pressure = p.p.toFloat().coerceIn(0f, 1f))
                last = el
            } catch (_: IllegalArgumentException) {
                // duplicate or out-of-order point: skip it
            }
        }
        if (batch.size == 0) return null
        return runCatching { InkStroke(brushFor(s.tool, s.color, s.width), batch) }.getOrNull()
    }

    /** Ink's own renderer, kept only for the debug render check; see [FinishedInk] for why the canvas avoids it. */
    fun meshRenderer(): CanvasStrokeRenderer = CanvasStrokeRenderer.create()
}

/**
 * A finished stroke ready to draw: ink's outline as an ordinary filled path, in page units.
 *
 * Ink's own renderer draws a finished stroke as a packed mesh that a shader unpacks, and the GPU of at
 * least one new phone gets that wrong: ragged edges and long black spikes the moment the pen lifts.
 * The stroke being drawn uses unpacked meshes and is fine. Checked on a real one with
 * RenderCheckReceiver; run that again before going back to meshes.
 */
class FinishedInk(ink: InkStroke) {
    private val paths: List<Path> = (0 until ink.shape.getRenderGroupCount()).map { ink.shape.outlinesToPath(it) }
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; color = ink.brush.colorIntArgb }

    /** The canvas already carries the page-to-screen transform. */
    fun draw(canvas: Canvas) { for (p in paths) canvas.drawPath(p, paint) }
}
