package com.danielodea.livepad.data

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import com.danielodea.livepad.core.LayerList
import com.danielodea.livepad.core.Layers
import com.danielodea.livepad.core.OldInk
import com.danielodea.livepad.core.SessionReducer
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import java.io.ByteArrayOutputStream
import java.io.File

/**
 * Draws a page on the phone: the gallery's and the pages' small pictures, and exports with no computer there.
 * Same rules as the server's `render/snapshot.ts`: page 1000 units wide, white paper, the picture
 * contained and centred, pen width scaled by pressure, highlighter at 35 % over a single path.
 */
class LocalRender(private val file: (design: String, path: String) -> File?) {
    /** layers: "all" (paper, picture, ink), "ink" (transparent, ink only), "image" (paper and picture). */
    fun render(state: SessionState, pageId: String, layers: String, longSide: Int): Bitmap? {
        val page = state.pages.firstOrNull { it.id == pageId } ?: return null
        val aspect = page.aspect.coerceIn(0.1, 10.0)
        val pageH = PAGE_WIDTH / aspect
        val scale = if (aspect >= 1) longSide / PAGE_WIDTH else longSide / pageH
        val w = Math.round(PAGE_WIDTH * scale).toInt().coerceAtLeast(1)
        val h = Math.round(pageH * scale).toInt().coerceAtLeast(1)
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        if (layers != "ink") c.drawColor(Color.WHITE)
        if (layers != "ink") {
            fun at(path: String?) = path?.let { file(state.id, it) }?.takeIf { it.exists() }
            at(page.refImage)?.let { drawPicture(c, it, w, h, 1.0) }
            Layers.shownUnderlay(page)?.let { u ->
                at(u.image ?: SessionReducer.findOption(state, u.optionId)?.image)?.let { drawPicture(c, it, w, h, u.opacity) }
            }
            for (im in Layers.shownImages(state, pageId)) drawPlaced(c, state, im, scale)
        }
        if (layers != "image") {
            val ink = Layers.shownInk(state, pageId)
            if (layers == "all" && ink.old.isNotEmpty()) {
                // as one layer, so lines that cross do not add up
                c.saveLayerAlpha(null, (OldInk.STILL * 255).toInt())
                ink.old.forEach { drawStroke(c, it, scale.toFloat()) }
                c.restore()
            }
            ink.fresh.forEach { drawStroke(c, it, scale.toFloat()) }
        }
        return bmp
    }

    private fun drawPlaced(c: Canvas, state: SessionState, im: PlacedImage, scale: Double) {
        val img = file(state.id, im.image)?.takeIf { it.exists() }?.let { decode(it, (maxOf(im.w, im.h) * scale).toInt()) } ?: return
        c.save()
        c.translate((im.x * scale).toFloat(), (im.y * scale).toFloat())
        c.rotate(im.rot.toFloat())
        val hw = (im.w * scale / 2).toFloat()
        val hh = (im.h * scale / 2).toFloat()
        c.drawBitmap(img, null, RectF(-hw, -hh, hw, hh), Paint(Paint.FILTER_BITMAP_FLAG))
        c.restore()
    }

    /** One layer alone, hidden or not, for its row in Layers. */
    fun layer(state: SessionState, pageId: String, row: LayerList.Row, longSide: Int): Bitmap? {
        val page = state.pages.firstOrNull { it.id == pageId } ?: return null
        val pageH = PAGE_WIDTH / page.aspect.coerceIn(0.1, 10.0)
        val scale = longSide / maxOf(PAGE_WIDTH, pageH)
        // square, the page in the middle
        val bmp = Bitmap.createBitmap(longSide, longSide, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        val w = (PAGE_WIDTH * scale).toInt()
        val h = (pageH * scale).toInt()
        c.translate((longSide - w) / 2f, (longSide - h) / 2f)
        when (row) {
            is LayerList.Row.Ink -> row.strokes.forEach { drawStroke(c, it, scale.toFloat(), least = 2f) }
            is LayerList.Row.Image -> drawPlaced(c, state, row.image, scale)
            is LayerList.Row.Picked -> page.underlay?.let { u -> u.image ?: SessionReducer.findOption(state, u.optionId)?.image }
                ?.let { file(state.id, it) }?.takeIf { it.exists() }?.let { drawPicture(c, it, w, h, 1.0) }
        }
        return bmp
    }

    fun png(state: SessionState, pageId: String, layers: String, longSide: Int): ByteArray? {
        val bmp = render(state, pageId, layers, longSide) ?: return null
        return ByteArrayOutputStream().use { out -> bmp.compress(Bitmap.CompressFormat.PNG, 100, out); out.toByteArray() }
    }

    private fun drawPicture(c: Canvas, f: File, w: Int, h: Int, opacity: Double) {
        val img = decode(f, maxOf(w, h)) ?: return
        val k = minOf(w.toFloat() / img.width, h.toFloat() / img.height)
        val dw = img.width * k
        val dh = img.height * k
        val paint = Paint(Paint.FILTER_BITMAP_FLAG).apply { alpha = (opacity * 255).toInt().coerceIn(0, 255) }
        c.drawBitmap(img, null, RectF((w - dw) / 2, (h - dh) / 2, (w + dw) / 2, (h + dh) / 2), paint)
    }

    /** Not larger than it will be drawn, give or take: a gallery of photos would not fit in memory. */
    private fun decode(f: File, long: Int): android.graphics.Bitmap? {
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(f.path, o)
        var n = 1
        while (maxOf(o.outWidth, o.outHeight) / (n * 2) >= long.coerceAtLeast(1)) n *= 2
        return BitmapFactory.decodeFile(f.path, BitmapFactory.Options().apply { inSampleSize = n })
    }

    /** [least]: no line thinner than this, so a tiny picture still shows it. */
    private fun drawStroke(c: Canvas, s: Stroke, scale: Float, least: Float = 0.5f) {
        val pts = s.points
        if (pts.isEmpty()) return
        val color = runCatching { Color.parseColor(s.color) }.getOrDefault(Color.BLACK)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            this.color = color
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            style = Paint.Style.STROKE
        }
        if (s.tool == "highlighter") {
            paint.alpha = (HIGHLIGHTER_ALPHA * 255).toInt()
            paint.strokeWidth = (s.width * scale).toFloat()
            val path = Path().apply {
                moveTo((pts[0].x * scale).toFloat(), (pts[0].y * scale).toFloat())
                for (p in pts.drop(1)) lineTo((p.x * scale).toFloat(), (p.y * scale).toFloat())
                if (pts.size == 1) lineTo((pts[0].x * scale).toFloat() + 0.01f, (pts[0].y * scale).toFloat())
            }
            c.drawPath(path, paint)
            return
        }
        fun widthAt(p: Double) = maxOf(least.toDouble(), s.width * scale * (MIN_PRESSURE_WIDTH + (1 - MIN_PRESSURE_WIDTH) * p)).toFloat()
        if (pts.size == 1) {
            paint.style = Paint.Style.FILL
            c.drawCircle((pts[0].x * scale).toFloat(), (pts[0].y * scale).toFloat(), widthAt(pts[0].p) / 2, paint)
            return
        }
        for (i in 1 until pts.size) {
            val a = pts[i - 1]
            val b = pts[i]
            paint.strokeWidth = widthAt((a.p + b.p) / 2)
            c.drawLine((a.x * scale).toFloat(), (a.y * scale).toFloat(), (b.x * scale).toFloat(), (b.y * scale).toFloat(), paint)
        }
    }

    companion object {
        const val PAGE_WIDTH = 1000.0
        /** shared/fixtures/look-ink.json (InkLookTest) */
        const val HIGHLIGHTER_ALPHA = 0.4
        const val MIN_PRESSURE_WIDTH = 0.35
    }
}
