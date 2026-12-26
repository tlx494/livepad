package com.danielodea.livepad.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/** WCAG 2 contrast between two opaque colours. Pure, so the token tests run on the JVM. */
object Contrast {
    fun argb(c: Color): Long {
        fun ch(v: Float) = (v * 255f + 0.5f).toLong().coerceIn(0, 255)
        return (0xFFL shl 24) or (ch(c.red) shl 16) or (ch(c.green) shl 8) or ch(c.blue)
    }

    fun parse(hex: String): Long = 0xFF000000L or hex.removePrefix("#").takeLast(6).toLong(16)

    fun luminance(argb: Long): Double {
        fun lin(v: Long): Double {
            val c = v / 255.0
            return if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)
        }
        return 0.2126 * lin((argb shr 16) and 0xFF) + 0.7152 * lin((argb shr 8) and 0xFF) + 0.0722 * lin(argb and 0xFF)
    }

    fun ratio(a: Long, b: Long): Double {
        val la = luminance(a)
        val lb = luminance(b)
        return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
    }

    fun ratio(a: Color, b: Color): Double = ratio(argb(a), argb(b))

    /**
     * An ink as a mark on the app's own [surface]: as it is where it shows, lighter where it would drown. Black ink on
     * the dark theme is [text].
     */
    fun seen(hex: String, surface: Color, text: Color): Color {
        val ink = Color(parse(hex))
        if (ratio(ink, surface) < 1.6) return text
        var c = ink
        for (i in 1..10) { if (ratio(c, surface) >= 3.0) return c; c = lerp(ink, text, i / 10f) }
        return c
    }

    /** The ring around a dot of [ink] on [panel]: [ring] where the ink is close to the panel (black in the dark, white or yellow in the light), else [quiet]. */
    fun edge(ink: Color, panel: Color, ring: Color, quiet: Color): Color = if (ratio(ink, panel) < 3.0) ring else quiet
}
