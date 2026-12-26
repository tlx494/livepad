package com.danielodea.livepad

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.EncodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.PI
import kotlin.math.sin
import kotlin.random.Random

/**
 * Pictures of a pairing code, as the camera hands them over, read by the scanner's reader and by the one LivePad
 * had before (ZXing, on the part of the picture its stock screen read). Prints share read and time per picture:
 *   adb -s emulator-5554 logcat -s CodeReader
 */
@RunWith(AndroidJUnit4::class)
class CodeReaderTest {
    private val w = 1920
    private val h = 1440
    // as long as a real one; the key is made up
    private val text = "livepad://pair?host=192.168.100.100%3A7777&name=Studio-MacBook-Pro.local%3A7777&code=${"0123456789abcdef-_ABCD"}&id=cmp_0123456789abcdef&computer=Studio-MacBook-Pro"

    private data class Scene(val size: Float, val x: Float = 0.5f, val y: Float = 0.5f, val turn: Float = 0f, val lean: Float = 0f,
                             val dark: Int = 0, val light: Int = 255, val moire: Float = 0f, val blur: Int = 0, val noise: Int = 6)

    private fun qr(dark: Int, light: Int): Bitmap {
        val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.L, EncodeHintType.MARGIN to 3))
        val k = 12
        val b = Bitmap.createBitmap(m.width * k, m.height * k, Bitmap.Config.ARGB_8888)
        val px = IntArray(b.width * b.height) { i -> val v = if (m[(i % b.width) / k, (i / b.width) / k]) dark else light; Color.rgb(v, v, v) }
        b.setPixels(px, 0, b.width, 0, 0, b.width, b.height)
        return b
    }

    /** [Scene.size] is the code's side as a share of the width of the picture held upright, x and y its place in the room left. */
    private fun draw(s: Scene, rnd: Random): Bitmap {
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(b)
        c.drawColor(Color.rgb(92, 84, 78))
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        repeat(60) { p.color = Color.rgb(rnd.nextInt(40, 220), rnd.nextInt(40, 220), rnd.nextInt(40, 220)); val x = rnd.nextFloat() * w; val y = rnd.nextFloat() * h; c.drawRect(x, y, x + rnd.nextInt(20, 400), y + rnd.nextInt(10, 200), p) }
        p.textSize = 34f; p.color = Color.BLACK
        repeat(20) { c.drawText("Options land here after you lift the pen", rnd.nextFloat() * w, rnd.nextFloat() * h, p) }
        val code = qr(s.dark, s.light)
        val side = s.size * h
        val room = side * 0.75f // a turned code stays inside the picture
        val cx = if (s.turn == 0f) side / 2 + s.x * (w - side) else room + s.x * (w - 2 * room)
        val cy = if (s.turn == 0f) side / 2 + s.y * (h - side) else room + s.y * (h - 2 * room)
        val m = Matrix()
        val n = code.width.toFloat()
        val far = side / 2 * (1 - s.lean)
        m.setPolyToPoly(floatArrayOf(0f, 0f, n, 0f, n, n, 0f, n), 0, floatArrayOf(-far, -side / 2, far, -side / 2, side / 2, side / 2, -side / 2, side / 2), 0, 4)
        m.postRotate(s.turn); m.postTranslate(cx, cy)
        c.drawBitmap(code, m, Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG))
        var out = b
        if (s.blur > 0) out = Bitmap.createScaledBitmap(Bitmap.createScaledBitmap(b, w / s.blur, h / s.blur, true), w, h, true)
        val px = IntArray(w * h); out.getPixels(px, 0, w, 0, 0, w, h)
        val f = 2 * PI / (3.1 + rnd.nextDouble())
        for (i in px.indices) {
            val x = i % w; val y = i / w
            // the screen's own grid against the camera's: two fine waves whose sum beats slowly
            val k = if (s.moire == 0f) 1.0 else 1 - s.moire * (0.5 + 0.25 * sin(f * (x + 0.07 * y)) + 0.25 * sin(f * 1.04 * (y - 0.05 * x)))
            val d = rnd.nextInt(-s.noise, s.noise + 1)
            fun ch(v: Int) = (v * k + d).toInt().coerceIn(0, 255)
            px[i] = Color.rgb(ch(Color.red(px[i])), ch(Color.green(px[i])), ch(Color.blue(px[i])))
        }
        return Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888)
    }

    private val reader = BarcodeScanning.getClient(BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build())
    private val old = MultiFormatReader().apply { setHints(null) }

    private fun readNew(b: Bitmap): Boolean = Tasks.await(reader.process(InputImage.fromBitmap(b, 0))).any { it.rawValue == text }

    /** CameraPreview.calculateFramingRect of zxing-android-embedded 4.3.0, on a 19.5:9 screen lying down: the edges were never read. */
    private fun oldPart(b: Bitmap): RGBLuminanceSource {
        val seen = (w * 9 / 19.5).toInt(); val inset = seen / 10
        val cw = w - 2 * inset; val ch = seen - 2 * inset
        val px = IntArray(cw * ch); b.getPixels(px, 0, cw, inset, (h - seen) / 2 + inset, cw, ch)
        return RGBLuminanceSource(cw, ch, px)
    }
    private fun readOld(s: RGBLuminanceSource): Boolean = try {
        old.decodeWithState(BinaryBitmap(HybridBinarizer(s))).text == text
    } catch (_: Exception) { false } finally { old.reset() }

    @Test fun readsCodesAnywhereInThePicture() {
        val corners = listOf(0f to 0f, 1f to 0f, 0f to 1f, 1f to 1f)
        val cases = linkedMapOf<String, (Int, Random) -> Scene>(
            "centre, 35 %" to { _, _ -> Scene(0.35f) },
            "top left, 25 %" to { _, _ -> Scene(0.25f, 0f, 0f) },
            "top right, 25 %" to { _, _ -> Scene(0.25f, 1f, 0f) },
            "bottom left, 25 %" to { _, _ -> Scene(0.25f, 0f, 1f) },
            "bottom right, 25 %" to { _, _ -> Scene(0.25f, 1f, 1f) },
            "anywhere, 15 % of the width" to { _, r -> Scene(0.15f, r.nextFloat(), r.nextFloat()) },
            "centre, 15 % of the width" to { _, _ -> Scene(0.15f) },
            "centre, 10 % of the width" to { _, _ -> Scene(0.10f) },
            "turned 30 degrees, 30 %" to { i, _ -> Scene(0.3f, turn = if (i % 2 == 0) 30f else -30f) },
            "leaning away, 35 %" to { i, _ -> Scene(0.35f, lean = 0.2f + 0.02f * i) },
            "low contrast, 30 %" to { _, _ -> Scene(0.3f, dark = 105, light = 150) },
            "off a screen with moire, 30 %" to { _, _ -> Scene(0.3f, moire = 0.5f) },
            "out of focus, 40 %" to { _, _ -> Scene(0.4f, blur = 4) },
            "small, turned, moire, corner" to { i, _ -> corners[i % 4].let { Scene(0.2f, it.first, it.second, turn = 20f, moire = 0.3f) } },
        )
        repeat(3) { readNew(draw(Scene(0.3f), Random(it))) } // the first picture loads the model
        val each = 8
        var all = 0; var new = 0; var before = 0
        val tNew = mutableListOf<Double>(); val tOld = mutableListOf<Double>()
        for ((name, scene) in cases) {
            var n = 0; var o = 0
            repeat(each) { i ->
                val rnd = Random(name.hashCode() + i)
                val b = draw(scene(i, rnd), rnd)
                var t = System.nanoTime()
                if (readNew(b)) n++
                tNew += (System.nanoTime() - t) / 1e6
                val part = oldPart(b)
                t = System.nanoTime()
                if (readOld(part)) o++
                tOld += (System.nanoTime() - t) / 1e6
            }
            all += each; new += n; before += o
            android.util.Log.i("CodeReader", "%-32s new %d/%d   old %d/%d".format(name, n, each, o, each))
        }
        fun mid(l: List<Double>) = l.sorted()[l.size / 2]
        fun high(l: List<Double>) = l.sorted()[l.size * 95 / 100]
        android.util.Log.i("CodeReader", "all: new %d/%d, %.0f ms median, %.0f ms p95; old %d/%d, %.0f ms median, %.0f ms p95"
            .format(new, all, mid(tNew), high(tNew), before, all, mid(tOld), high(tOld)))
        assertTrue("read $new of $all", new >= all * 0.9)
    }
}
