package com.danielodea.livepad.ui.theme

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ApplicationInfo
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.core.graphics.drawable.toDrawable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.danielodea.livepad.R
import com.danielodea.livepad.data.ThemeMode

/** How much of the Monitor readouts the canvas shows (`docs/design-native.md`, "Readout strength"). */
enum class Readouts { OFF, SUBTLE, FULL;
    companion object { fun parse(s: String?): Readouts? = entries.firstOrNull { it.name.equals(s, ignoreCase = true) } }
}

/** Every colour role of the Native look, one set per theme. Values: `docs/design-native.md`, Colour. */
data class LpColors(
    val isDark: Boolean,
    val surface: Color,
    val surface2: Color,
    val surface3: Color,
    val line: Color,
    val text: Color,
    val textDim: Color,
    val accent: Color,
    val onAccent: Color,
    val tally: Color,
    val ok: Color,
    val warn: Color,
    val warnFill: Color,
    val paper: Color,
    val shadow: Color,
)

object LpPalette {
    val Light = LpColors(
        isDark = false,
        surface = Color(0xFFFFFFFF),
        surface2 = Color(0xFFF2F2F7),
        surface3 = Color(0xFFECECF0),
        line = Color(0xFFE3E3E8),
        text = Color(0xFF1C1C1E),
        textDim = Color(0xFF8A8A8E),
        accent = Color(0xFF0A7CFF),
        onAccent = Color(0xFFFFFFFF),
        tally = Color(0xFFC26A00),
        ok = Color(0xFF248A3D),
        warn = Color(0xFFD70015),
        warnFill = Color(0x1AD70015),
        paper = Color(0xFFFFFFFF),
        shadow = Color(0x24000000),
    )
    val Dark = LpColors(
        isDark = true,
        surface = Color(0xFF000000),
        surface2 = Color(0xFF1C1C1E),
        surface3 = Color(0xFF2C2C2E),
        line = Color(0xFF2C2C2E),
        text = Color(0xFFF2F2F7),
        textDim = Color(0xFF8D8D93),
        accent = Color(0xFF0A84FF),
        onAccent = Color(0xFFFFFFFF),
        tally = Color(0xFFFF9F0A),
        ok = Color(0xFF30D158),
        warn = Color(0xFFFF453A),
        warnFill = Color(0x29FF453A),
        paper = Color(0xFFFFFFFF),
        shadow = Color(0x00000000),
    )
}

/**
 * Every colour, font and spacing value in the app (the Native look, `docs/design-native.md`).
 * Colours follow the theme: each getter reads the current scheme, which is Compose state, so a read inside a
 * composable recomposes when the OS switches light and dark, and a read in a View's onDraw gets the current
 * value. Never copy one into a field.
 */
object LP {
    private var current by mutableStateOf(LpPalette.Light)
    val colors: LpColors get() = current
    internal fun use(c: LpColors) { if (current != c) current = c }
    val isDark: Boolean get() = current.isDark

    /** Readout strength; SUBTLE is the default. Debug builds take `--es lp.readouts off|subtle|full` on launch. */
    var readouts by mutableStateOf(Readouts.SUBTLE)

    // Colour roles
    val surface: Color get() = current.surface
    val surface2: Color get() = current.surface2
    val surface3: Color get() = current.surface3
    val line: Color get() = current.line
    val text: Color get() = current.text
    val textDim: Color get() = current.textDim
    val accent: Color get() = current.accent
    val onAccent: Color get() = current.onAccent
    val tally: Color get() = current.tally
    val ok: Color get() = current.ok
    val warn: Color get() = current.warn
    val warnFill: Color get() = current.warnFill
    val paper: Color get() = current.paper
    val shadow: Color get() = current.shadow

    // Round 1 names, kept for code that already uses them
    val desk: Color get() = current.surface2          // around the page
    val bar: Color get() = current.surface
    val barLine: Color get() = current.line
    val ink: Color get() = current.text               // text
    val inkDim: Color get() = current.textDim         // partial words, secondary text
    val placeholder: Color get() = current.surface3
    val selectionStroke: Color get() = current.accent
    const val SELECTION_FILL_ALPHA = 0.10f
    val lassoStroke: Color get() = current.accent
    val pickedRing: Color get() = current.accent

    // Inks: drawn on the white page, so the same in both themes. Six presets, three widths (page units at pressure 1.0).
    val penColors = listOf("#1C1C1E", "#FF3B30", "#0040DD", "#248A3D", "#AF52DE", "#8E8E93")
    /** The highlighter is always this yellow; the pen colour does not apply to it. */
    const val HIGHLIGHTER_COLOR = "#FFD60A"
    val penWidths = listOf(2.5, 5.0, 10.0)
    const val HIGHLIGHTER_WIDTH_FACTOR = 9.0
    /** The width at any point of the slider; the whole numbers are the presets. */
    fun penWidth(at: Float): Double {
        val x = at.coerceIn(0f, penWidths.lastIndex.toFloat())
        val a = penWidths[x.toInt()]
        val b = penWidths[(x.toInt() + 1).coerceAtMost(penWidths.lastIndex)]
        return a * Math.pow(b / a, (x - x.toInt()).toDouble())
    }
    /** 0.4 of 255: shared/fixtures/look-ink.json (InkLookTest) */
    const val HIGHLIGHTER_ALPHA = 0x66
    const val BRUSH_EPSILON = 0.05f       // page units
    const val ERASER_RADIUS_PX = 14f
    const val PAGE_MARGIN_PX = 16f
    const val LASSO_WIDTH_PX = 3f
    const val LASSO_DASH_PX = 14f

    // Spacing steps 4, 8, 12, 16, 24
    val gapXs = 4.dp
    val gapS = 8.dp
    val gapM = 12.dp
    val gapL = 16.dp
    val gapXl = 24.dp
    val toolHeight = 36.dp
    val target = 48.dp                    // smallest touch target
    val targetNarrow = 44.dp              // pill targets on screens under 380 dp
    val narrowWidth = 380.dp
    val icon = 24.dp
    val swatchSize = 28.dp
    val stripThumbMax = 120.dp
    val sheetCorner = 20.dp               // the panel under the page
    val handleHeight = 24.dp
    val corner = 14.dp                    // sheets, popovers, pictures
    val thumbCorner = 10.dp               // options inside the strip
    val micSize = 48.dp
    val tallyRing = 3.dp
    val tallyGap = 2.dp
    val topBarHeight = 52.dp
    /** transcript (two lines), or one line and the lane, beside the mic */
    val speechRowHeight = 72.dp
    val stripThumbSide = 80.dp             // options sideways, two beside each other
    val levelHeight = 4.dp
    val wideLayout = 700.dp

    // Type: Figtree, one variable file for every weight (licence: assets/licences); five sizes (caption, label, body, title, heading)
    @OptIn(ExperimentalTextApi::class)
    val font = FontFamily(listOf(FontWeight.Normal, FontWeight.Medium, FontWeight.SemiBold, FontWeight.Bold).map {
        Font(R.font.figtree, it, variationSettings = FontVariation.Settings(FontVariation.weight(it.weight)))
    })
    val captionSize = 12.sp
    val labelSize = 14.sp
    val bodyLargeSize = 16.sp
    val titleSize = 18.sp
    val headingSize = 22.sp
    val bodySize = labelSize
    val smallSize = captionSize
    val transcriptSize = bodyLargeSize

    // Motion: one curve for everything
    val ease = CubicBezierEasing(0.2f, 0f, 0f, 1f)
    const val PRESS_MS = 120
    const val POP_MS = 180
    const val SHEET_MS = 240
    /** the panel under the page comes to rest (mockup mic-r2) */
    val settle = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)
    const val SETTLE_MS = 260
    const val TALLY_MS = 300
}

private fun scheme(c: LpColors) = if (c.isDark) darkColorScheme(
    primary = c.accent, onPrimary = c.onAccent,
    surface = c.surface, onSurface = c.text, onSurfaceVariant = c.textDim,
    surfaceContainerLowest = c.surface, surfaceContainerLow = c.surface2, surfaceContainer = c.surface2,
    surfaceContainerHigh = c.surface2, surfaceContainerHighest = c.surface3, surfaceVariant = c.surface3,
    background = c.surface, onBackground = c.text, outline = c.textDim, outlineVariant = c.line,
    error = c.warn, secondaryContainer = c.surface3, onSecondaryContainer = c.text,
) else lightColorScheme(
    primary = c.accent, onPrimary = c.onAccent,
    surface = c.surface, onSurface = c.text, onSurfaceVariant = c.textDim,
    surfaceContainerLowest = c.surface, surfaceContainerLow = c.surface2, surfaceContainer = c.surface2,
    surfaceContainerHigh = c.surface2, surfaceContainerHighest = c.surface3, surfaceVariant = c.surface3,
    background = c.surface, onBackground = c.text, outline = c.textDim, outlineVariant = c.line,
    error = c.warn, secondaryContainer = c.surface3, onSecondaryContainer = c.text,
)

private fun typography(c: LpColors): Typography {
    val base = TextStyle(fontFamily = LP.font, color = c.text)
    return Typography(
        headlineSmall = base.copy(fontSize = LP.headingSize, fontWeight = FontWeight.SemiBold, lineHeight = 28.sp),
        titleLarge = base.copy(fontSize = LP.headingSize, fontWeight = FontWeight.SemiBold, lineHeight = 28.sp),
        titleMedium = base.copy(fontSize = LP.titleSize, fontWeight = FontWeight.SemiBold, lineHeight = 24.sp),
        bodyLarge = base.copy(fontSize = LP.bodyLargeSize, lineHeight = 22.sp),
        bodyMedium = base.copy(fontSize = LP.labelSize, lineHeight = 20.sp),
        bodySmall = base.copy(fontSize = LP.captionSize, lineHeight = 16.sp, color = c.textDim),
        labelLarge = base.copy(fontSize = LP.labelSize, fontWeight = FontWeight.Medium, lineHeight = 20.sp),
        labelMedium = base.copy(fontSize = LP.captionSize, fontWeight = FontWeight.Medium, lineHeight = 16.sp),
        labelSmall = base.copy(fontSize = LP.captionSize, lineHeight = 16.sp, color = c.textDim),
    )
}

private tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

/**
 * The Native look, light or dark. [mode] is the user's choice (`AppSettings.theme`); SYSTEM follows
 * the OS. No colour extraction from the wallpaper (decision 17).
 */
@Composable
fun LivePadTheme(mode: ThemeMode = ThemeMode.SYSTEM, content: @Composable () -> Unit) {
    val dark = when (mode) {
        ThemeMode.SYSTEM -> isSystemInDarkTheme()
        ThemeMode.LIGHT -> false
        ThemeMode.DARK -> true
    }
    val colors = if (dark) LpPalette.Dark else LpPalette.Light
    LP.use(colors)
    val context = LocalContext.current
    remember(context) {
        val debuggable = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (debuggable) Readouts.parse(context.activity()?.intent?.getStringExtra("lp.readouts"))?.let { LP.readouts = it }
        true
    }
    // the app's own choice, not the phone's: with Dark picked on a light phone the clock was black on black
    DisposableEffect(context, dark) {
        (context.activity() as? ComponentActivity)?.let { a ->
            val clear = android.graphics.Color.TRANSPARENT
            val style = if (dark) SystemBarStyle.dark(clear) else SystemBarStyle.light(clear, clear)
            a.enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
            a.window.isNavigationBarContrastEnforced = false
            a.window.setBackgroundDrawable(colors.surface.toArgb().toDrawable())
        }
        onDispose { }
    }
    val scheme = remember(colors) { scheme(colors) }
    val type = remember(colors) { typography(colors) }
    MaterialTheme(colorScheme = scheme, typography = type, content = content)
}
