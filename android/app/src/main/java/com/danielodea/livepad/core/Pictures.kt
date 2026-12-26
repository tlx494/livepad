package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.ImageUpdate
import com.danielodea.livepad.protocol.PlacedImage
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong
import kotlin.math.sin

/**
 * Placed pictures: where a new one lands, and what moving, resizing and turning one does. Page units, centre
 * and degrees clockwise. The rules are those of web/src/logic/pictures.ts; keep the two the same.
 */
object Pictures {
    enum class Corner(val sx: Int, val sy: Int) { NW(-1, -1), NE(1, -1), SE(1, 1), SW(-1, 1) }

    /** No smaller than this on its short side. */
    const val MIN_SIDE = 24.0
    private const val SNAP_DEG = 3.0

    private fun rad(d: Double) = d * PI / 180
    private fun tenth(n: Double) = (n * 10).roundToLong() / 10.0
    private fun turn(x: Double, y: Double, deg: Double) =
        Pair(x * cos(rad(deg)) - y * sin(rad(deg)), x * sin(rad(deg)) + y * cos(rad(deg)))
    private fun whole(deg: Double) = ((deg % 360) + 360) % 360

    /** Size of a new picture: in its own proportions, half the page, or nearly all of it for a design made from it. */
    fun firstSize(width: Int, height: Int, pageH: Double, large: Boolean = false): Pair<Double, Double> {
        val part = if (large) 0.92 else 0.5
        val k = min(1000 * part / width, pageH * part / height)
        return tenth(width * k) to tenth(height * k)
    }

    /** Centre of the [n]-th of several, each a little further down and right, and never off the page. */
    fun firstPlace(at: Pair<Double, Double>?, n: Int, pageH: Double): Pair<Double, Double> {
        val (x, y) = at ?: (500.0 to pageH / 2)
        return tenth((x + n * 36).coerceIn(0.0, 1000.0)) to tenth((y + n * 36).coerceIn(0.0, pageH))
    }

    /** A page point seen from the picture: 0,0 is its centre, unturned. */
    fun inside(im: PlacedImage, x: Double, y: Double) = turn(x - im.x, y - im.y, -im.rot)

    /** The topmost picture under a page point. [list] is bottom first. [slop]: how far outside still counts. */
    fun at(list: List<PlacedImage>, x: Double, y: Double, slop: Double = 0.0): PlacedImage? = list.lastOrNull {
        val (px, py) = inside(it, x, y)
        abs(px) <= it.w / 2 + slop && abs(py) <= it.h / 2 + slop
    }

    /** Where a corner of the picture is on the page. */
    fun corner(im: PlacedImage, c: Corner): Pair<Double, Double> {
        val (x, y) = turn(c.sx * im.w / 2, c.sy * im.h / 2, im.rot)
        return im.x + x to im.y + y
    }

    /** Drag a corner to a page point: the one across stays where it is, and the proportions stay. */
    fun resize(im: PlacedImage, c: Corner, toX: Double, toY: Double): PlacedImage {
        val far = turn(-c.sx * im.w / 2, -c.sy * im.h / 2, im.rot)
        val fx = im.x + far.first
        val fy = im.y + far.second
        val (dx, dy) = turn(toX - fx, toY - fy, -im.rot)
        val along = (dx * c.sx * im.w + dy * c.sy * im.h) / (im.w * im.w + im.h * im.h)
        val k = max(MIN_SIDE / min(im.w, im.h), along)
        val w = im.w * k
        val h = im.h * k
        val mid = turn(c.sx * w / 2, c.sy * h / 2, im.rot)
        return im.copy(w = tenth(w), h = tenth(h), x = tenth(fx + mid.first), y = tenth(fy + mid.second))
    }

    /** Turn it so its top points at a page point; it catches on the quarter turns. */
    fun rotate(im: PlacedImage, toX: Double, toY: Double): PlacedImage = im.copy(rot = snap(atan2(toY - im.y, toX - im.x) * 180 / PI + 90))

    private fun snap(deg: Double): Double {
        val quarter = (deg / 90).roundToLong() * 90.0
        return tenth(whole(if (abs(deg - quarter) < SNAP_DEG) quarter else deg)) % 360
    }

    fun move(im: PlacedImage, dx: Double, dy: Double) = im.copy(x = tenth(im.x + dx), y = tenth(im.y + dy))

    /**
     * Two fingers on the picture: it follows them. Each pair is (x, y) on the page when they landed and now;
     * the spot under the fingers' middle stays under it.
     */
    fun pinch(start: PlacedImage, a0: Pair<Double, Double>, b0: Pair<Double, Double>, a1: Pair<Double, Double>, b1: Pair<Double, Double>): PlacedImage {
        val from = hypot(b0.first - a0.first, b0.second - a0.second).coerceAtLeast(1.0)
        val k = max(MIN_SIDE / min(start.w, start.h), hypot(b1.first - a1.first, b1.second - a1.second) / from)
        val raw = (atan2(b1.second - a1.second, b1.first - a1.first) - atan2(b0.second - a0.second, b0.first - a0.first)) * 180 / PI
        val rot = snap(start.rot + raw)
        val m0 = (a0.first + b0.first) / 2 to (a0.second + b0.second) / 2
        val m1 = (a1.first + b1.first) / 2 to (a1.second + b1.second) / 2
        val off = turn((start.x - m0.first) * k, (start.y - m0.second) * k, rot - start.rot)
        return start.copy(x = tenth(m1.first + off.first), y = tenth(m1.second + off.second), w = tenth(start.w * k), h = tenth(start.h * k), rot = rot)
    }

    /** Only what changed; null when nothing did. */
    fun change(from: PlacedImage, to: PlacedImage): ImageUpdate? {
        val u = ImageUpdate(
            to.id,
            x = to.x.takeIf { it != from.x }, y = to.y.takeIf { it != from.y },
            w = to.w.takeIf { it != from.w }, h = to.h.takeIf { it != from.h },
            rot = to.rot.takeIf { it != from.rot }, z = to.z.takeIf { it != from.z },
        )
        return u.takeIf { it != ImageUpdate(to.id) }
    }

    fun topZ(list: List<PlacedImage>): Int = list.fold(0) { m, i -> max(m, i.z + 1) }

    /** The pictures that change when one goes a step up (1) or down (-1) past its neighbour; none at that end. */
    fun step(list: List<PlacedImage>, id: String, dir: Int): List<PlacedImage> {
        val i = list.indexOfFirst { it.id == id }
        val next = list.getOrNull(i + dir)
        if (i < 0 || next == null) return emptyList()
        val beyond = list.getOrNull(i + 2 * dir)
        if (beyond == null || (beyond.z - next.z) * dir > 1) return listOf(list[i].copy(z = next.z + dir))
        val order = list.toMutableList()
        order[i] = next
        order[i + dir] = list[i]
        return order.mapIndexedNotNull { z, x -> if (x.z == z) null else x.copy(z = z) }
    }
}
