package com.danielodea.livepad.ui.scan

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Size
import android.view.HapticFeedbackConstants
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.DrawableRes
import androidx.camera.core.CameraSelector
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.mlkit.vision.MlKitAnalyzer
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.danielodea.livepad.R
import com.danielodea.livepad.core.PairLink
import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.ui.appSettings
import com.danielodea.livepad.ui.kit.LpIcons
import com.danielodea.livepad.ui.kit.OutlineButton
import com.danielodea.livepad.ui.kit.PlainScreen
import com.danielodea.livepad.ui.theme.LP
import com.danielodea.livepad.ui.theme.LpPalette
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.ZoomSuggestionOptions
import com.google.mlkit.vision.barcode.common.Barcode
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.Executors

/**
 * The scanner: the camera edge to edge, read everywhere in the picture, on the phone alone. The brackets are a
 * hint; a code need not be inside them. [onFound] gets one LivePad code, after which the reading stops.
 */
@Composable
fun ScanScreen(onBack: () -> Unit, onEnterCode: () -> Unit, onFound: (PairLink) -> Unit) {
    val context = LocalContext.current
    var allowed by remember { mutableStateOf(context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    var answered by remember { mutableStateOf(false) }
    val activity = LocalActivity.current
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed = it; answered = true }
    // allowed in the phone's settings meanwhile
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val look = androidx.lifecycle.LifecycleEventObserver { _, e ->
            if (e == androidx.lifecycle.Lifecycle.Event.ON_RESUME && !allowed) allowed = context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        }
        lifecycle.addObserver(look)
        onDispose { lifecycle.removeObserver(look) }
    }
    if (allowed) {
        Scanner(onBack, onFound)
    } else {
        PlainScreen(stringResource(R.string.pair_scan), onBack) {
            Column(Modifier.fillMaxSize().padding(LP.gapXl), horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(LP.gapL, Alignment.CenterVertically)) {
                Text(
                    stringResource(if (answered) R.string.scan_no_camera else R.string.perm_camera_scan_body),
                    Modifier.widthIn(max = 320.dp),
                    style = MaterialTheme.typography.bodyLarge,
                    color = LP.text,
                    textAlign = TextAlign.Center,
                )
                OutlineButton(stringResource(R.string.scan_allow), accent = true) {
                    // refused for good: Android shows no question any more, only its settings help
                    if (!answered || activity?.shouldShowRequestPermissionRationale(Manifest.permission.CAMERA) == true) ask.launch(Manifest.permission.CAMERA)
                    else context.startActivity(appSettings(context.packageName))
                }
                OutlineButton(stringResource(R.string.pair_enter), onClick = onEnterCode)
            }
        }
    }
}

/** The camera's own resolution for reading: enough for a code across a seventh of the picture. */
private val READ_SIZE = Size(1920, 1440)
private const val FOUND_MS = 180

@Composable
private fun Scanner(onBack: () -> Unit, onFound: (PairLink) -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val still = remember { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
    val watch = remember { ScanWatch(SystemClock.elapsedRealtime()) }
    val auto = remember { AutoZoom() }
    val zoom = remember { Animatable(1f) }
    var line by remember { mutableStateOf(ScanWatch.Line.LOOKING) }
    var code by remember { mutableStateOf<Rect?>(null) }
    var codeWide by remember { mutableStateOf(false) }
    var torch by remember { mutableStateOf(false) }
    var hasTorch by remember { mutableStateOf(false) }

    val camera = remember { LifecycleCameraController(context) }
    DisposableEffect(owner) {
        val worker = Executors.newSingleThreadExecutor()
        val main = ContextCompat.getMainExecutor(context)
        fun zoomTo(ratio: Float) = scope.launch {
            val from = camera.zoomState.value?.zoomRatio ?: 1f
            zoom.snapTo(from)
            zoom.animateTo(ratio, if (still) snap() else tween(LP_ZOOM_MS, easing = FastOutSlowInEasing)) { camera.setZoomRatio(value) }
        }
        val reader = BarcodeScanning.getClient(
            BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).setZoomSuggestionOptions(
                ZoomSuggestionOptions.Builder { ratio ->
                    auto.wanted(ratio, SystemClock.elapsedRealtime()).also { if (it) main.execute { zoomTo(ratio.coerceAtMost(camera.zoomState.value?.maxZoomRatio ?: 1f)) } }
                }.setMaxSupportedZoomRatio(5f).build(),
            ).build(),
        )
        camera.cameraSelector = CameraSelector.DEFAULT_BACK_CAMERA
        camera.setEnabledUseCases(CameraController.IMAGE_ANALYSIS)
        camera.imageAnalysisResolutionSelector = ResolutionSelector.Builder()
            .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
            .setResolutionStrategy(ResolutionStrategy(READ_SIZE, ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER)).build()
        camera.setImageAnalysisAnalyzer(worker, MlKitAnalyzer(listOf(reader), CameraController.COORDINATE_SYSTEM_VIEW_REFERENCED, main) { result ->
            val seen = result.getValue(reader).orEmpty()
            val now = SystemClock.elapsedRealtime()
            val pairing = watch.seen(seen.mapNotNull { it.rawValue }, now)
            line = watch.line(now)
            if (pairing != null) {
                camera.clearImageAnalysisAnalyzer()
                code = seen.firstOrNull { Pairing.scanned(it.rawValue.orEmpty()) != null }?.boundingBox
                    ?.let { Rect(it.left.toFloat(), it.top.toFloat(), it.right.toFloat(), it.bottom.toFloat()) }
                codeWide = view.width > view.height
                scope.launch {
                    // the brackets arrive, then the tick, then on
                    delay(if (still) 0L else FOUND_MS.toLong())
                    view.performHapticFeedback(if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY)
                    delay(FOUND_MS.toLong())
                    onFound(pairing)
                }
            }
        })
        camera.bindToLifecycle(owner)
        camera.initializationFuture.addListener({ hasTorch = runCatching { camera.cameraInfo?.hasFlashUnit() == true }.getOrDefault(false) }, main)
        val tick = scope.launch {
            while (true) {
                delay(250)
                val now = SystemClock.elapsedRealtime()
                line = watch.line(now)
                if (line != ScanWatch.Line.FOUND && auto.giveUp(now)) zoomTo(1f)
            }
        }
        onDispose { tick.cancel(); camera.unbind(); camera.clearImageAnalysisAnalyzer(); reader.close(); worker.shutdown() }
    }
    LightBars()

    BoxWithConstraints(Modifier.fillMaxSize().background(Color.Black)) {
        AndroidView(
            factory = { c ->
                PreviewView(c).apply {
                    // drawn with the rest of the window, so it leaves with the screen and never flashes black
                    implementationMode = PreviewView.ImplementationMode.COMPATIBLE
                    controller = camera
                    @Suppress("ClickableViewAccessibility") // only listens; the view still handles pinch and tap to focus
                    setOnTouchListener { _, e -> if (e.pointerCount > 1) auto.pinched(); false }
                }
            },
            modifier = Modifier.fillMaxSize(),
        )

        val density = LocalDensity.current
        val wide = maxWidth > maxHeight
        val side = minOf(maxWidth * 0.68f, maxHeight * (if (wide) 0.56f else 0.5f), 300.dp)
        val rest = with(density) {
            val s = side.toPx()
            val cy = maxHeight.toPx() * (if (wide) 0.45f else 0.46f)
            Rect(Offset(maxWidth.toPx() / 2 - s / 2, cy - s / 2), androidx.compose.ui.geometry.Size(s, s))
        }
        // after a turn of the phone the code is elsewhere: back to the middle
        LaunchedEffect(wide) { if (wide != codeWide) code = null }
        Brackets(rest, code, still)
        Plate(Modifier.offset(y = with(density) { rest.bottom.toDp() } + LP.gapXl).align(Alignment.TopCenter), line)

        Box(Modifier.fillMaxSize().safeDrawingPadding().padding(LP.gapM)) {
            RoundPlate(LpIcons.back, stringResource(R.string.feat_back), Modifier.align(Alignment.TopStart), onBack)
            if (hasTorch) RoundPlate(if (torch) LpIcons.torchOff else LpIcons.torch, stringResource(if (torch) R.string.scan_torch_off else R.string.scan_torch_on),
                Modifier.align(Alignment.TopEnd)) { torch = !torch; camera.enableTorch(torch) }
        }
    }
}

private const val LP_ZOOM_MS = 240

/** Four rounded corners. They breathe while looking and go to the code once it is read. */
@Composable
private fun Brackets(rest: Rect, code: Rect?, still: Boolean) {
    val breath = if (still) 0f else rememberInfiniteTransition(label = "looking").animateFloat(
        0f, 1f, infiniteRepeatable(tween(1300, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "breath").value
    val go by animateFloatAsState(if (code != null) 1f else 0f, if (still) snap() else tween(FOUND_MS, easing = LP.ease), label = "go")
    Canvas(Modifier.fillMaxSize()) {
        val calm = rest.inflate(rest.width * 0.035f * breath)
        val r = if (code == null) calm else {
            val to = code.inflate(10.dp.toPx())
            Rect(calm.left + (to.left - calm.left) * go, calm.top + (to.top - calm.top) * go, calm.right + (to.right - calm.right) * go, calm.bottom + (to.bottom - calm.bottom) * go)
        }
        val corner = minOf(24.dp.toPx(), r.width / 4, r.height / 4)
        val leg = corner * 0.9f
        val p = Path()
        for ((x, sx) in listOf(r.left to 1f, r.right to -1f)) for ((y, sy) in listOf(r.top to 1f, r.bottom to -1f)) {
            p.moveTo(x, y + sy * (corner + leg))
            p.lineTo(x, y + sy * corner)
            p.quadraticTo(x, y, x + sx * corner, y)
            p.lineTo(x + sx * (corner + leg), y)
        }
        // a dark edge, so white corners show on a white page too
        drawPath(p, LpPalette.Dark.surface2, style = Stroke(8.dp.toPx(), cap = StrokeCap.Round))
        drawPath(p, Color.White, style = Stroke(4.dp.toPx(), cap = StrokeCap.Round))
    }
}

/** The one line, on a solid plate that shows over any picture. */
@Composable
private fun Plate(modifier: Modifier, line: ScanWatch.Line) {
    val text = stringResource(when (line) {
        ScanWatch.Line.LOOKING -> R.string.scan_looking
        ScanWatch.Line.WHERE -> R.string.scan_where
        ScanWatch.Line.FOREIGN -> R.string.scan_foreign
        ScanWatch.Line.FOUND -> R.string.pair_checking
    })
    Text(text, modifier.widthIn(max = 320.dp).clip(RoundedCornerShape(20.dp)).background(LpPalette.Dark.surface2)
        .semantics { liveRegion = LiveRegionMode.Polite }.padding(horizontal = LP.gapL, vertical = LP.gapS + 2.dp),
        color = LpPalette.Dark.text, style = MaterialTheme.typography.labelLarge, textAlign = TextAlign.Center)
}

@Composable
private fun RoundPlate(@DrawableRes icon: Int, label: String, modifier: Modifier, onClick: () -> Unit) {
    Box(
        modifier.size(LP.target).clip(CircleShape).background(LpPalette.Dark.surface2)
            .clickable(role = Role.Button, onClickLabel = label) { onClick() }.semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Icon(painterResource(icon), null, tint = LpPalette.Dark.text, modifier = Modifier.size(LP.icon)) }
}

/** White clock, battery and navigation over the picture, whatever the theme; again after a turn of the phone. */
@Composable
private fun LightBars() {
    val view = LocalView.current
    val window = LocalActivity.current?.window ?: return
    val bars = WindowCompat.getInsetsController(window, view)
    val turned = LocalConfiguration.current
    LaunchedEffect(turned) {
        repeat(3) { window.isNavigationBarContrastEnforced = false; bars.isAppearanceLightStatusBars = false; bars.isAppearanceLightNavigationBars = false; delay(120) }
    }
    DisposableEffect(Unit) {
        onDispose { bars.isAppearanceLightStatusBars = !LP.isDark; bars.isAppearanceLightNavigationBars = !LP.isDark }
    }
}
