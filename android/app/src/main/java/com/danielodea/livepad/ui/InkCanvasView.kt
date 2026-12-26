package com.danielodea.livepad.ui

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.os.SystemClock
import android.view.DragEvent
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import androidx.compose.ui.graphics.toArgb
import androidx.ink.authoring.InProgressStrokeId
import androidx.ink.authoring.InProgressStrokesFinishedListener
import androidx.ink.authoring.InProgressStrokesView
import androidx.ink.brush.Brush
import androidx.ink.strokes.StrokeInput
import com.danielodea.livepad.ToolKind
import com.danielodea.livepad.LivePadApp
import com.danielodea.livepad.core.ExamineTap
import com.danielodea.livepad.core.FingerTaps
import com.danielodea.livepad.core.HitTest
import com.danielodea.livepad.core.OldInk
import com.danielodea.livepad.core.Pictures
import com.danielodea.livepad.core.PenButton
import com.danielodea.livepad.core.Pressure
import com.danielodea.livepad.core.ProgressBatcher
import com.danielodea.livepad.core.StrokeHandoff
import com.danielodea.livepad.core.TouchRule
import com.danielodea.livepad.diag.CanvasSnapshot
import com.danielodea.livepad.diag.Diag
import com.danielodea.livepad.protocol.StrokeProgress
import com.danielodea.livepad.core.Lasso
import com.danielodea.livepad.core.Cover
import com.danielodea.livepad.core.Viewport
import com.danielodea.livepad.core.WaitingInk
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.Point
import com.danielodea.livepad.protocol.Selection
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.Tools
import com.danielodea.livepad.protocol.XY
import com.danielodea.livepad.ui.theme.LP
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import androidx.ink.strokes.Stroke as InkStroke

/**
 * The drawing surface. Pen input goes to androidx.ink's front-buffered [InProgressStrokesView]; finished
 * strokes become protocol strokes in page units. One finger draws and two move and zoom ([TouchRule]).
 */
@SuppressLint("ViewConstructor")
class InkCanvasView(context: Context, private val callbacks: Callbacks) : FrameLayout(context),
    InProgressStrokesFinishedListener {

    interface Callbacks {
        fun onStroke(stroke: Stroke)
        fun onErase(ids: List<String>)
        fun onLasso(polygon: List<XY>, t0: Long, t1: Long)
        fun sessionTime(monoMs: Long): Long
        fun newStrokeId(): String
        fun onAspect(aspect: Double)
        fun onPen(down: Boolean)
        fun onZoomed(zoomed: Boolean)
        /** Two or three fingers tapped the page together. */
        fun onTap(fingers: Int)
        /** A finger rests on the page: the menu for this spot. [image]: the picture under it. */
        fun onHold(x: Float, y: Float, page: Pair<Double, Double>, image: PlacedImage?)
        /** The picture in hand was moved, resized or turned. */
        fun onPicture(image: PlacedImage)
        /** A press beside it puts it down. */
        fun onPictureDown()
        /** Where its tick goes; null when nothing is in hand. */
        fun onPictureBox(box: RectF?)
        /** Something was dragged here from another app. True: it is taken. */
        fun onDropped(event: DragEvent, page: Pair<Double, Double>): Boolean
    }

    /** A placed picture and its pixels; null while they are read. */
    data class Placed(val image: PlacedImage, val bitmap: Bitmap?)

    data class Model(
        val pageId: String? = null,
        val aspect: Double = 0.75,
        /** New ink. */
        val strokes: List<Stroke> = emptyList(),
        /** Ink from before the last pick, drawn faint under the new. */
        val old: List<Stroke> = emptyList(),
        /** Bottom first. */
        val images: List<Placed> = emptyList(),
        val ref: Bitmap? = null,
        val underlay: Bitmap? = null,
        val underlayOpacity: Float = 1f,
        val selection: Selection? = null,
    )

    data class Config(
        val tool: ToolKind = ToolKind.PEN,
        val color: String = LP.penColors[0],
        val width: Double = LP.penWidths[1],
        val fingerDraw: Boolean = true,
        val penButton: PenButton = PenButton.ERASE,
        val pressure: Pressure = Pressure.NORMAL,
        /** The canvas is in front: nothing covers it whole. */
        val front: Boolean = true,
    )

    private enum class Mode { NONE, DRAW, ERASE, LASSO, PAN, PICTURE }

    private class Pending(val id: String, val tool: String, val color: String, val width: Double, val downMono: Long)

    private val inProgress = InProgressStrokesView(context)

    /** Old ink on a view of its own: its breath is that view's alpha, so nothing is drawn again for it. */
    private val oldInk = object : View(context) {
        override fun onDraw(canvas: Canvas) = drawOldInk(canvas)
    }
    private val newInk = object : View(context) {
        override fun onDraw(canvas: Canvas) = drawNewInk(canvas)
    }
    private var ebb = OldInk.Mode.OFF
    private var breath: ValueAnimator? = null
    private var penDown = false
    private var penUpAt = 0L

    /** The picture in hand, with what it was when the fingers landed. */
    var picture: Placed? = null
        set(value) {
            if (field == value) return
            field = value
            invalidate()
            newInk.invalidate()
            postBox()
        }
    private var grip: Grip? = null
    private class Grip(val from: PlacedImage, val corner: Pictures.Corner?, val start: Pair<Double, Double>, var second: Pair<Pair<Double, Double>, Pair<Double, Double>>? = null)
    private val snapshot = CanvasSnapshot(this)

    var model = Model()
        set(value) {
            val pageChanged = value.pageId != field.pageId || value.aspect != field.aspect
            field = value
            val ids = (value.strokes + value.old).mapTo(HashSet()) { it.id }
            erasing.retainAll(ids)
            waitingInk.page(ids, SystemClock.uptimeMillis())
            inkCache.keys.retainAll(ids + waitingInk.ids())
            if (pageChanged) { viewport = null; callbacks.onZoomed(false) }
            redraw()
            breathe()
            postBox()
        }

    var config = Config()
        set(value) { field = value; breathe() }

    private var viewport: Viewport? = null
    private val taps = FingerTaps(TAP_SLOP_DP * resources.displayMetrics.density)
    /** The view as it was when the first finger landed: a tap leaves it there. */
    private var viewBefore: Viewport? = null
    private var fitScale = 1.0
    private val inkCache = HashMap<String, FinishedInk>()
    private val pending = HashMap<InProgressStrokeId, Pending>()
    private val waitingInk = WaitingInk<Pair<Stroke, FinishedInk>>()
    private val erasing = LinkedHashSet<String>()
    private val gestureErased = ArrayList<String>()

    /** Live ink to the Mac: `stroke.progress` while the pen moves, at most 20 a second. */
    private val progress = ProgressBatcher()
    private var progressStroke: Pending? = null

    /** The finished stroke is sent on pen up from these samples, not when ink hands it back (round 3 F). */
    private val handoff = StrokeHandoff()

    private fun session() = (context.applicationContext as? LivePadApp)?.graph?.session

    private fun progressPoints(e: MotionEvent): List<Point> {
        val idx = e.findPointerIndex(activePointer)
        if (idx < 0) return emptyList()
        val v = vp()
        val out = ArrayList<Point>(e.historySize + 1)
        fun add(x: Float, y: Float, p: Float, t: Long) {
            val (px, py) = v.screenToPage(x.toDouble(), y.toDouble())
            out += Point(round2(px), round2(py), round3(p.toDouble().coerceIn(0.0, 1.0)), callbacks.sessionTime(t))
        }
        for (h in 0 until e.historySize) add(e.getHistoricalX(idx, h), e.getHistoricalY(idx, h), e.getHistoricalPressure(idx, h), e.getHistoricalEventTime(h))
        add(e.getX(idx), e.getY(idx), e.getPressure(idx), e.eventTime)
        return out
    }

    private fun sendProgress(e: MotionEvent) {
        val p = progressStroke ?: return
        val pageId = model.pageId ?: return
        val pts = progressPoints(e)
        handoff.add(pts)
        val batch = progress.add(pts, e.eventTime) ?: return
        session()?.strokeProgress(StrokeProgress(p.id, pageId, p.tool, p.color, p.width, batch))
    }

    /** When the pen last touched or hovered: a finger right after that is a palm. */
    private var penSeenMono: Long? = null
    private var downX = 0f
    private var downY = 0f
    private var movedPx = 0f
    private var downOrientation = 0

    override fun dispatchHoverEvent(e: MotionEvent): Boolean {
        if (e.pointerCount > 0 && isPen(e, 0)) penSeenMono = e.eventTime
        return super.dispatchHoverEvent(e)
    }

    private var mode = Mode.NONE
    private var activePointer = -1
    private var activeStroke: InProgressStrokeId? = null
    private var lassoPts = ArrayList<XY>()
    private var lassoDownMono = 0L
    private var eraserAt: Pair<Float, Float>? = null
    private var panCx = 0f
    private var panCy = 0f
    private var panSpan = 0f

    private val deskPaint = Paint().apply { color = LP.desk.toArgb() }
    private val paperPaint = Paint().apply { color = LP.paper.toArgb() }
    private val bmpPaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val boxPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val dashes = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; pathEffect = DashPathEffect(floatArrayOf(14f, 14f), 0f) }
    private val selFill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = LP.selectionStroke.copy(alpha = LP.SELECTION_FILL_ALPHA).toArgb(); style = Paint.Style.FILL
    }
    private val selLine = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = LP.selectionStroke.copy(alpha = 0.6f).toArgb(); style = Paint.Style.STROKE
        strokeWidth = LP.LASSO_WIDTH_PX; pathEffect = DashPathEffect(floatArrayOf(LP.LASSO_DASH_PX, LP.LASSO_DASH_PX / 2), 0f)
    }
    private val lassoLine = Paint(selLine).apply { color = LP.lassoStroke.toArgb() }
    private val eraserPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = LP.inkDim.toArgb(); style = Paint.Style.STROKE; strokeWidth = 2f
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        session()?.onRemoteInk = { post { newInk.invalidate() } }
    }

    override fun onDetachedFromWindow() {
        session()?.onRemoteInk = null
        breath?.cancel(); breath = null; ebb = OldInk.Mode.OFF
        removeCallbacks(hold); removeCallbacks(holdOver)
        // turning the phone replaces this view: a stroke still under the pen is kept as far as it got
        if (activeStroke != null) { keepStroke(); pen(false); activeStroke = null; mode = Mode.NONE }
        super.onDetachedFromWindow()
    }

    init {
        setWillNotDraw(false)
        addView(oldInk, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        addView(newInk, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        addView(inProgress, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        inProgress.addFinishedStrokesListener(this)
    }

    // ---------- transforms ----------

    private fun vp(): Viewport {
        viewport?.let { return it }
        val fitted = fitted()
        fitScale = fitted.scale
        viewport = fitted
        return fitted
    }

    private fun pageToScreenMatrix(): Matrix {
        val v = vp()
        return Matrix().apply { setScale(v.scale.toFloat(), v.scale.toFloat()); postTranslate(v.tx.toFloat(), v.ty.toFloat()) }
    }

    private fun screenToPageMatrix(): Matrix = Matrix().also { pageToScreenMatrix().invert(it) }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        viewport = null
        Diag.log("canvas", "${w}x$h")
        post { postBox() }
        tellShape()
    }

    private fun fitted() = Viewport.fit(width.toFloat(), height.toFloat(), model.aspect, LP.PAGE_MARGIN_PX, covered)

    /**
     * What the panel covers now. The fitted page follows it; a page he moved or zoomed stays where he put it. Under a
     * pen nothing moves: then it waits for the pen to leave.
     */
    var covered = Cover()
        set(value) {
            coverLater = value.takeIf { penDown }
            if (penDown || field == value) return
            val his = zoomed(viewport)
            field = value
            if (his) return
            viewport = null
            redraw()
            postBox()
        }
    private var coverLater: Cover? = null

    /** What the panel covers where he left it, for the shape of a new page. */
    var shape = Cover()
        set(value) { if (field != value) { field = value; tellShape() } }

    private fun tellShape() { shape.aspect(width, height)?.let(callbacks::onAspect) }

    // ---------- brushes ----------

    private fun brushFor(tool: String, color: String, width: Double): Brush = InkGeometry.brushFor(tool, color, width)

    private fun inkFor(s: Stroke): FinishedInk? = inkCache[s.id] ?: buildInk(s)?.also { inkCache[s.id] = it }

    private fun buildInk(s: Stroke): FinishedInk? = InkGeometry.build(s)?.let { FinishedInk(it) }

    // ---------- drawing ----------

    /** Theme colours are read at draw time so the desk, selection and lasso follow light and dark. */
    private fun applyThemeColours() {
        deskPaint.color = LP.desk.toArgb()
        paperPaint.color = LP.paper.toArgb()
        selFill.color = LP.selectionStroke.copy(alpha = LP.SELECTION_FILL_ALPHA).toArgb()
        selLine.color = LP.selectionStroke.copy(alpha = 0.6f).toArgb()
        lassoLine.color = LP.lassoStroke.toArgb()
        eraserPaint.color = LP.inkDim.toArgb()
    }

    override fun onDraw(canvas: Canvas) {
        applyThemeColours()
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), deskPaint)
        if (width == 0 || height == 0) return
        val v = vp()
        val pageRect = pageRect(v)
        canvas.drawRect(pageRect, paperPaint)
        canvas.save()
        canvas.clipRect(pageRect)
        model.ref?.let { canvas.drawBitmap(it, null, fitRect(it, pageRect), bmpPaint) }
        model.underlay?.let {
            bmpPaint.alpha = (model.underlayOpacity * 255).roundToInt().coerceIn(0, 255)
            canvas.drawBitmap(it, null, fitRect(it, pageRect), bmpPaint)
            bmpPaint.alpha = 255
        }
        for (p in model.images) if (p.image.id != picture?.image?.id) drawPlaced(canvas, p, v)
        picture?.takeIf { it.image.pageId == model.pageId }?.let { drawPlaced(canvas, it, v) }
        canvas.restore()
    }

    private fun drawPlaced(canvas: Canvas, p: Placed, v: Viewport) {
        val bmp = p.bitmap ?: return
        val im = p.image
        val (x, y) = v.pageToScreen(im.x, im.y)
        val w = (im.w * v.scale / 2).toFloat()
        val h = (im.h * v.scale / 2).toFloat()
        canvas.save()
        canvas.translate(x.toFloat(), y.toFloat())
        canvas.rotate(im.rot.toFloat())
        canvas.drawBitmap(bmp, null, RectF(-w, -h, w, h), bmpPaint)
        canvas.restore()
    }

    private fun pageRect(v: Viewport) = RectF(v.tx.toFloat(), v.ty.toFloat(),
        (v.tx + Viewport.PAGE_WIDTH * v.scale).toFloat(), (v.ty + Viewport.pageHeight(model.aspect) * v.scale).toFloat())

    private fun drawOldInk(canvas: Canvas) {
        if (width == 0 || height == 0 || model.old.isEmpty()) return
        canvas.clipRect(pageRect(vp()))
        canvas.concat(pageToScreenMatrix())
        for (s in model.old) {
            if (s.id in erasing) continue
            // nothing may move, so dashes say that it is old
            if (ebb == OldInk.Mode.STILL) canvas.drawPath(centreLine(s), dashes.apply { color = android.graphics.Color.parseColor(s.color); strokeWidth = s.width.toFloat() })
            else inkFor(s)?.draw(canvas)
        }
    }

    private fun centreLine(s: Stroke) = Path().apply {
        s.points.forEachIndexed { i, p -> if (i == 0) moveTo(p.x.toFloat(), p.y.toFloat()) else lineTo(p.x.toFloat(), p.y.toFloat()) }
    }

    private fun drawNewInk(canvas: Canvas) {
        if (width == 0 || height == 0) return
        val v = vp()
        canvas.save()
        canvas.clipRect(pageRect(v))
        canvas.save()
        canvas.concat(pageToScreenMatrix())
        for (s in model.strokes) {
            if (s.id in erasing) continue
            inkFor(s)?.draw(canvas)
        }
        val inModel = model.strokes.mapTo(HashSet()) { it.id }
        for ((s, ink) in waitingInk.waiting()) if (s.id !in erasing) ink.draw(canvas)
        // Ink another client is drawing right now (stroke.progress).
        session()?.remoteStrokes(model.pageId)?.forEach { s -> if (s.id !in inModel && s.points.size > 1) buildInk(s)?.draw(canvas) }
        canvas.restore()
        model.selection?.let { sel ->
            if (sel.polygon.size >= 3) {
                val path = polyPath(sel.polygon, v, close = true)
                canvas.drawPath(path, selFill)
                canvas.drawPath(path, selLine)
            }
        }
        if (mode == Mode.LASSO && lassoPts.size > 1) canvas.drawPath(polyPath(lassoPts, v, close = false), lassoLine)
        canvas.restore()
        eraserAt?.let { (x, y) -> canvas.drawCircle(x, y, LP.ERASER_RADIUS_PX, eraserPaint) }
        picture?.let { drawBox(canvas, it.image, v) }
    }

    /** The box of the picture in hand: an outline and a handle on each corner. */
    private fun drawBox(canvas: Canvas, im: PlacedImage, v: Viewport) {
        val d = resources.displayMetrics.density
        val at = Pictures.Corner.entries.map { c -> Pictures.corner(im, c).let { v.pageToScreen(it.first, it.second) } }
        val accent = LP.accent.toArgb()
        boxPaint.style = Paint.Style.STROKE; boxPaint.color = accent; boxPaint.strokeWidth = 2 * d
        canvas.drawPath(Path().apply {
            at.forEachIndexed { i, (x, y) -> if (i == 0) moveTo(x.toFloat(), y.toFloat()) else lineTo(x.toFloat(), y.toFloat()) }
            close()
        }, boxPaint)
        for ((x, y) in at) {
            boxPaint.style = Paint.Style.FILL; boxPaint.color = LP.paper.toArgb()
            canvas.drawCircle(x.toFloat(), y.toFloat(), 7 * d, boxPaint)
            boxPaint.style = Paint.Style.STROKE; boxPaint.color = accent
            canvas.drawCircle(x.toFloat(), y.toFloat(), 7 * d, boxPaint)
        }
    }

    /** Tells the screen where the box is, so that its tick can go beside it. */
    private fun postBox() {
        val im = picture?.image
        if (im == null || width == 0) { callbacks.onPictureBox(null); return }
        val v = vp()
        val at = Pictures.Corner.entries.map { c -> Pictures.corner(im, c).let { v.pageToScreen(it.first, it.second) } }
        callbacks.onPictureBox(RectF(at.minOf { it.first }.toFloat(), at.minOf { it.second }.toFloat(), at.maxOf { it.first }.toFloat(), at.maxOf { it.second }.toFloat()))
    }

    // ---------- old ink's breath ----------

    private val holdOver = Runnable { breathe() }

    private fun pen(down: Boolean) {
        penDown = down
        if (!down) penUpAt = SystemClock.uptimeMillis()
        if (!down) coverLater?.let { coverLater = null; covered = it }
        callbacks.onPen(down)
        breathe()
    }

    private fun breathe() {
        val since = SystemClock.uptimeMillis() - penUpAt
        val want = OldInk.mode(model.old.isNotEmpty(), ValueAnimator.areAnimatorsEnabled(), penDown, if (penUpAt == 0L) Long.MAX_VALUE else since, config.front && onScreen)
        removeCallbacks(holdOver)
        if (want == OldInk.Mode.HOLD && !penDown && since < OldInk.HOLD_AFTER_MS) postDelayed(holdOver, OldInk.HOLD_AFTER_MS - since)
        if (want == ebb) return
        ebb = want
        breath?.cancel()
        breath = null
        when (want) {
            OldInk.Mode.OFF -> oldInk.alpha = OldInk.LOW
            OldInk.Mode.STILL -> { oldInk.alpha = OldInk.STILL; oldInk.invalidate() }
            OldInk.Mode.HOLD -> oldInk.animate().alpha(OldInk.LOW).setDuration(250).start()
            OldInk.Mode.BREATHE -> {
                oldInk.animate().cancel()
                breath = ValueAnimator.ofFloat(OldInk.LOW, OldInk.HIGH).apply {
                    duration = OldInk.BREATH_MS / 2
                    repeatMode = ValueAnimator.REVERSE
                    repeatCount = ValueAnimator.INFINITE
                    addUpdateListener { oldInk.alpha = it.animatedValue as Float }
                    start()
                }
            }
        }
    }

    private var onScreen = true
    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        onScreen = isVisible
        breathe()
    }

    private fun redraw() {
        invalidate()
        oldInk.invalidate()
        newInk.invalidate()
    }

    private fun polyPath(pts: List<XY>, v: Viewport, close: Boolean) = Path().apply {
        pts.forEachIndexed { i, p ->
            val (x, y) = v.pageToScreen(p.x, p.y)
            if (i == 0) moveTo(x.toFloat(), y.toFloat()) else lineTo(x.toFloat(), y.toFloat())
        }
        if (close) close()
    }

    /** Fit a bitmap inside the page rect, centred, keeping its aspect. */
    private fun fitRect(b: Bitmap, r: RectF): RectF {
        val s = min(r.width() / b.width, r.height() / b.height)
        val w = b.width * s; val h = b.height * s
        val l = r.left + (r.width() - w) / 2; val t = r.top + (r.height() - h) / 2
        return RectF(l, t, l + w, t + h)
    }

    // ---------- input ----------

    override fun onInterceptTouchEvent(ev: MotionEvent) = true

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        val e = pressed(event)
        tapping(e)
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> down(e)
            MotionEvent.ACTION_POINTER_DOWN -> pointerDown(e)
            MotionEvent.ACTION_MOVE -> move(e)
            MotionEvent.ACTION_POINTER_UP -> pointerUp(e)
            MotionEvent.ACTION_UP -> up(e)
            MotionEvent.ACTION_CANCEL -> cancel(e)
        }
        // kept for the hold menu, which ends a gesture between two events
        lastEvent?.recycle()
        lastEvent = MotionEvent.obtain(e)
        if (e !== event) e.recycle()
        return true
    }

    /** The pen's pressure as he set it: the line being drawn and the one that is kept are made from the same numbers. */
    private fun pressed(e: MotionEvent): MotionEvent {
        if (config.pressure == Pressure.NORMAL || (0 until e.pointerCount).none { isPen(e, it) }) return e
        val n = e.pointerCount
        val props = Array(n) { i -> MotionEvent.PointerProperties().also { e.getPointerProperties(i, it) } }
        fun coords(read: (Int, MotionEvent.PointerCoords) -> Unit) = Array(n) { i ->
            MotionEvent.PointerCoords().also { read(i, it); if (isPen(e, i)) it.pressure = config.pressure.of(it.pressure) }
        }
        fun at(h: Int) = coords { i, c -> if (h < e.historySize) e.getHistoricalPointerCoords(i, h, c) else e.getPointerCoords(i, c) }
        val out = MotionEvent.obtain(e.downTime, if (e.historySize > 0) e.getHistoricalEventTime(0) else e.eventTime, e.action, n, props, at(0),
            e.metaState, e.buttonState, e.xPrecision, e.yPrecision, e.deviceId, e.edgeFlags, e.source, e.flags)
        for (h in 1..e.historySize) out.addBatch(if (h < e.historySize) e.getHistoricalEventTime(h) else e.eventTime, at(h), e.metaState)
        return out
    }

    /** Two fingers undo, three redo; what they did to the page meanwhile is taken back. */
    private fun tapping(e: MotionEvent) {
        val i = e.actionIndex
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                if (e.actionMasked == MotionEvent.ACTION_DOWN) viewBefore = viewport
                taps.down(e.eventTime, e.getPointerId(i), e.getX(i), e.getY(i))
                if (isPen(e, i) || picture != null || penSeenMono?.let { e.eventTime - it < TouchRule.PALM_MS } == true) taps.spoil()
            }
            MotionEvent.ACTION_MOVE -> for (k in 0 until e.pointerCount) taps.move(e.getPointerId(k), e.getX(k), e.getY(k))
            MotionEvent.ACTION_CANCEL -> { taps.spoil(); taps.up(e.eventTime) }
            MotionEvent.ACTION_UP -> taps.up(e.eventTime)?.let { fingers ->
                viewport = viewBefore
                callbacks.onZoomed(zoomed(viewport))
                redraw()
                postBox()
                performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                Diag.log("touch", "taps_$fingers")
                callbacks.onTap(fingers)
            }
        }
    }

    private fun zoomed(v: Viewport?) = v != null && v != fitted()

    private fun isPen(e: MotionEvent, idx: Int): Boolean {
        val t = e.getToolType(idx)
        return t == MotionEvent.TOOL_TYPE_STYLUS || t == MotionEvent.TOOL_TYPE_ERASER
    }

    private fun down(e: MotionEvent) {
        activePointer = e.getPointerId(0)
        val pen = isPen(e, 0)
        val rubber = e.getToolType(0) == MotionEvent.TOOL_TYPE_ERASER || pen && buttonHeld(e) && config.penButton == PenButton.ERASE
        val act = TouchRule.down(pen || e.getToolType(0) == MotionEvent.TOOL_TYPE_MOUSE, config.fingerDraw,
            penSeenMono?.let { e.eventTime - it })
        if (pen) penSeenMono = e.eventTime
        downX = e.x; downY = e.y; movedPx = 0f
        picture?.let { held -> pictureDown(e, held.image); return }
        downOrientation = resources.configuration.orientation
        mode = when {
            rubber -> Mode.ERASE
            pen && buttonHeld(e) && config.penButton == PenButton.EXAMINE -> Mode.LASSO
            act == TouchRule.Act.PAN -> Mode.PAN
            act == TouchRule.Act.IGNORE -> Mode.NONE
            config.tool == ToolKind.ERASER -> Mode.ERASE
            config.tool == ToolKind.EXAMINE -> Mode.LASSO
            else -> Mode.DRAW
        }
        if (mode != Mode.PAN && mode != Mode.NONE) pen(true)
        // a finger, or the mouse's right button, resting on the page asks for its menu
        if (!pen && mode != Mode.NONE) postDelayed(hold, if ((e.buttonState and MotionEvent.BUTTON_SECONDARY) != 0) 0L else HOLD_MS)
        if (mode != Mode.DRAW) Diag.log("touch", "${if (pen) "pen" else "finger"} down: $mode")
        when (mode) {
            Mode.DRAW -> startStroke(e)
            Mode.ERASE -> { gestureErased.clear(); eraserAt = null; eraseAt(e.x, e.y) }
            Mode.LASSO -> {
                lassoPts = ArrayList(); lassoDownMono = e.eventTime
                addLasso(e.x, e.y)
            }
            Mode.PAN -> panBaseline(e, -1)
            Mode.NONE, Mode.PICTURE -> Unit
        }
    }

    private fun buttonHeld(e: MotionEvent) = (e.buttonState and (MotionEvent.BUTTON_STYLUS_PRIMARY or MotionEvent.BUTTON_SECONDARY)) != 0

    /** The button went down while the pen was drawing: the line ends here, and from here it erases. */
    private fun turnToEraser(e: MotionEvent) {
        if (mode != Mode.DRAW || config.penButton != PenButton.ERASE || !isPen(e, e.findPointerIndex(activePointer).coerceAtLeast(0)) || !buttonHeld(e)) return
        // a dot made on the way to the button is not a line
        if (movedPx <= HOLD_SLOP_DP * resources.displayMetrics.density) abortGesture(e) else finishGesture(e)
        gestureErased.clear(); eraserAt = null
        mode = Mode.ERASE
        Diag.log("touch", "button_erases")
    }

    /** The finger has not moved: what was begun is dropped and the menu opens where it rests. */
    private val hold = Runnable {
        if (movedPx > HOLD_SLOP_DP * resources.displayMetrics.density || mode == Mode.NONE || mode == Mode.PICTURE) return@Runnable
        lastEvent?.let { abortGesture(it) }
        pen(false)
        mode = Mode.NONE
        val page = vp().screenToPage(downX.toDouble(), downY.toDouble())
        performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
        callbacks.onHold(downX, downY, page, Pictures.at(model.images.map { it.image }, page.first, page.second))
    }
    private var lastEvent: MotionEvent? = null

    // ---------- the picture in hand ----------

    private fun pagePoint(e: MotionEvent, i: Int) = vp().screenToPage(e.getX(i).toDouble(), e.getY(i).toDouble())

    private fun pictureDown(e: MotionEvent, im: PlacedImage) {
        val at = pagePoint(e, 0)
        val reach = vp().screenLenToPage(HANDLE_DP * resources.displayMetrics.density.toDouble())
        val corner = Pictures.Corner.entries.map { it to Pictures.corner(im, it) }
            .map { (c, p) -> c to hypot(p.first - at.first, p.second - at.second) }.filter { it.second <= reach }.minByOrNull { it.second }?.first
        if (corner == null && Pictures.at(listOf(im), at.first, at.second, slop = reach / 2) == null) {
            // beside it: down it goes, and this touch draws nothing
            callbacks.onPictureDown()
            mode = Mode.NONE
            return
        }
        mode = Mode.PICTURE
        grip = Grip(im, corner, at)
    }

    private fun pictureMove(e: MotionEvent) {
        val g = grip ?: return
        val two = g.second
        val now = if (two != null && e.pointerCount >= 2) Pictures.pinch(g.from, two.first, two.second, pagePoint(e, 0), pagePoint(e, 1))
        else {
            val i = e.findPointerIndex(activePointer).takeIf { it >= 0 } ?: return
            val (x, y) = pagePoint(e, i)
            if (g.corner != null) Pictures.resize(g.from, g.corner, x, y) else Pictures.move(g.from, x - g.start.first, y - g.start.second)
        }
        callbacks.onPicture(now)
    }

    /** A finger came or went: from here the picture follows the ones that are left. */
    private fun regrip(e: MotionEvent, without: Int = -1) {
        val im = picture?.image ?: return
        val left = (0 until e.pointerCount).filter { it != without }
        if (left.isEmpty()) return
        activePointer = e.getPointerId(left[0])
        grip = Grip(im, null, pagePoint(e, left[0]), if (left.size >= 2) pagePoint(e, left[0]) to pagePoint(e, left[1]) else null)
    }

    override fun onDragEvent(event: DragEvent): Boolean = when (event.action) {
        DragEvent.ACTION_DRAG_STARTED -> event.clipDescription?.let { d -> (0 until d.mimeTypeCount).any { d.getMimeType(it).startsWith("image/") } } == true
        DragEvent.ACTION_DROP -> callbacks.onDropped(event, vp().screenToPage(event.x.toDouble(), event.y.toDouble()))
        else -> true
    }

    private fun startStroke(e: MotionEvent) {
        requestUnbufferedDispatch(e)
        val tool = if (config.tool == ToolKind.HIGHLIGHTER) Tools.HIGHLIGHTER else Tools.PEN
        val width = if (tool == Tools.HIGHLIGHTER) config.width * LP.HIGHLIGHTER_WIDTH_FACTOR else config.width
        val id = inProgress.startStroke(e, activePointer, brushFor(tool, config.color, width), screenToPageMatrix())
        val p = Pending(callbacks.newStrokeId(), tool, config.color, width, e.eventTime)
        pending[id] = p
        activeStroke = id
        progressStroke = p
        progress.begin(p.id)
        model.pageId?.let { handoff.begin(p.id, it, tool, config.color, width) }
        sendProgress(e)
    }

    private fun pointerDown(e: MotionEvent) {
        removeCallbacks(hold)
        when (mode) {
            Mode.PICTURE -> regrip(e)
            Mode.PAN -> panBaseline(e, -1)
            Mode.DRAW, Mode.LASSO, Mode.ERASE -> {
                // A second finger at the start of a finger stroke is a pinch; later, or beside the pen, ignore it.
                val idx = e.findPointerIndex(activePointer)
                if (idx >= 0 && !isPen(e, idx) && TouchRule.secondFingerPans(movedPx, PINCH_SLOP_DP * resources.displayMetrics.density)) {
                    abortGesture(e)
                    mode = Mode.PAN
                    panBaseline(e, -1)
                }
            }
            // two fingers always move the page, also when the first was taken for a palm
            Mode.NONE -> if ((0 until e.pointerCount).none { isPen(e, it) }) { mode = Mode.PAN; panBaseline(e, -1) }
        }
    }

    private fun move(e: MotionEvent) {
        e.findPointerIndex(activePointer).takeIf { it >= 0 }?.let { i ->
            movedPx = max(movedPx, hypot(e.getX(i) - downX, e.getY(i) - downY))
            if (isPen(e, i)) penSeenMono = e.eventTime
        }
        if (movedPx > HOLD_SLOP_DP * resources.displayMetrics.density) removeCallbacks(hold)
        turnToEraser(e)
        when (mode) {
            Mode.DRAW -> activeStroke?.let { inProgress.addToStroke(e, activePointer, it); sendProgress(e) }
            Mode.ERASE -> {
                val idx = e.findPointerIndex(activePointer)
                if (idx >= 0) {
                    for (h in 0 until e.historySize) eraseAt(e.getHistoricalX(idx, h), e.getHistoricalY(idx, h))
                    eraseAt(e.getX(idx), e.getY(idx))
                }
            }
            Mode.LASSO -> {
                val idx = e.findPointerIndex(activePointer)
                if (idx >= 0) {
                    for (h in 0 until e.historySize) addLasso(e.getHistoricalX(idx, h), e.getHistoricalY(idx, h))
                    addLasso(e.getX(idx), e.getY(idx))
                    redraw()
                }
            }
            Mode.PAN -> pan(e)
            Mode.PICTURE -> pictureMove(e)
            Mode.NONE -> Unit
        }
    }

    private fun pointerUp(e: MotionEvent) {
        val upId = e.getPointerId(e.actionIndex)
        if (mode == Mode.PICTURE) { regrip(e, e.actionIndex); return }
        if (mode == Mode.PAN) panBaseline(e, e.actionIndex)
        else if (upId == activePointer) finishGesture(e)
    }

    private fun up(e: MotionEvent) {
        removeCallbacks(hold)
        if (mode != Mode.PAN && mode != Mode.PICTURE) finishGesture(e)
        grip = null
        pen(false)
        mode = Mode.NONE
        activePointer = -1
    }

    private fun cancel(e: MotionEvent) {
        removeCallbacks(hold)
        grip = null
        val pen = e.findPointerIndex(activePointer).let { it >= 0 && isPen(e, it) }
        if (TouchRule.keepOnCancel(pen, turned = resources.configuration.orientation != downOrientation)) keepStroke()
        abortGesture(e)
        pen(false)
        mode = Mode.NONE
    }

    /** Sends what was drawn so far; the caller then ends the gesture. */
    private fun keepStroke() {
        if (mode != Mode.DRAW) return
        handoff.finish()?.let { s ->
            handoff.claim(s.id) // ink never hands this one back: it is cancelled there
            callbacks.onStroke(s)
            Diag.log("stroke", "${s.id} kept=cancel n=${s.points.size}")
        }
    }

    private fun finishGesture(e: MotionEvent) {
        when (mode) {
            Mode.DRAW -> activeStroke?.let {
                // the up event's own samples, then send at once: ink's onStrokesFinished waits for its next frame
                if (progressStroke != null) handoff.add(progressPoints(e))
                progress.end(); progressStroke = null
                handoff.finish()?.let { s ->
                    callbacks.onStroke(s)
                    Diag.log("stroke", "${s.id} ${s.tool} ${s.color} w=${s.width} n=${s.points.size} by=${if (isPen(e, 0)) "pen" else "finger"} page=${s.pageId}")
                }
                inProgress.finishStroke(e, activePointer, it)
            }
            Mode.ERASE -> {
                eraserAt = null
                if (gestureErased.isNotEmpty()) callbacks.onErase(gestureErased.toList())
                gestureErased.clear()
                redraw()
            }
            Mode.LASSO -> {
                val poly = Lasso.build(lassoPts, 0, 0)
                if (poly != null) {
                    callbacks.onLasso(poly.map { XY(round2(it.x), round2(it.y)) },
                        callbacks.sessionTime(lassoDownMono), callbacks.sessionTime(e.eventTime))
                } else {
                    ExamineTap.selectionToRemove(lassoPts, model.selection)?.let { session()?.removeSelection(it) }
                }
                lassoPts = ArrayList()
                redraw()
            }
            else -> Unit
        }
        activeStroke = null
        mode = Mode.NONE
    }

    private fun abortGesture(e: MotionEvent) {
        when (mode) {
            Mode.DRAW -> activeStroke?.let { pending.remove(it); progress.end(); progressStroke = null; handoff.cancel(); inProgress.cancelStroke(it, e) }
            Mode.ERASE -> { erasing.removeAll(gestureErased.toSet()); gestureErased.clear(); eraserAt = null }
            Mode.LASSO -> lassoPts = ArrayList()
            else -> Unit
        }
        activeStroke = null
        redraw()
    }

    /** Erase along the segment from the last eraser point so fast or sparse input does not skip strokes. */
    private fun eraseAt(x: Float, y: Float) {
        val last = eraserAt
        if (last != null) {
            val d = hypot(x - last.first, y - last.second)
            val steps = (d / (LP.ERASER_RADIUS_PX / 2)).toInt()
            for (i in 1 until steps) {
                val f = i.toFloat() / steps
                eraseOne(last.first + (x - last.first) * f, last.second + (y - last.second) * f)
            }
        }
        eraseOne(x, y)
    }

    private fun eraseOne(x: Float, y: Float) {
        val v = vp()
        val (px, py) = v.screenToPage(x.toDouble(), y.toDouble())
        val r = v.screenLenToPage(LP.ERASER_RADIUS_PX.toDouble())
        val candidates = (model.strokes + model.old).filter { it.id !in erasing } +
            waitingInk.waiting().map { it.first }.filter { it.id !in erasing }
        val pageId = model.pageId ?: return
        for (id in HitTest.hitIds(candidates, pageId, px, py, r)) {
            erasing += id; gestureErased += id
        }
        eraserAt = x to y
        redraw()
    }

    private fun addLasso(x: Float, y: Float) {
        val (px, py) = vp().screenToPage(x.toDouble(), y.toDouble())
        lassoPts.add(XY(px, py))
    }

    private fun panBaseline(e: MotionEvent, skipIndex: Int) {
        var sx = 0f; var sy = 0f; var n = 0
        for (i in 0 until e.pointerCount) if (i != skipIndex) { sx += e.getX(i); sy += e.getY(i); n++ }
        if (n == 0) return
        panCx = sx / n; panCy = sy / n
        var span = 0f
        for (i in 0 until e.pointerCount) if (i != skipIndex) span += hypot(e.getX(i) - panCx, e.getY(i) - panCy)
        panSpan = if (n > 1) span / n else 0f
    }

    private fun pan(e: MotionEvent) {
        val oldCx = panCx; val oldCy = panCy; val oldSpan = panSpan
        panBaseline(e, -1)
        var v = vp().panBy((panCx - oldCx).toDouble(), (panCy - oldCy).toDouble())
        if (oldSpan > 0f && panSpan > 0f && e.pointerCount > 1) {
            v = v.zoomAbout(panCx.toDouble(), panCy.toDouble(), (panSpan / oldSpan).toDouble(), base = fitScale)
        }
        viewport = v
        callbacks.onZoomed(true)
        redraw()
        postBox()
    }

    /** Back to the fitted page view. */
    fun resetView() {
        viewport = null
        callbacks.onZoomed(false)
        redraw()
        postBox()
    }

    // ---------- finished strokes from ink ----------

    override fun onStrokesFinished(strokes: Map<InProgressStrokeId, InkStroke>) {
        val now = SystemClock.uptimeMillis()
        for ((ipId, ink) in strokes) {
            val p = pending.remove(ipId) ?: continue
            // sent on pen up already: keep ink's stroke for drawing only
            handoff.claim(p.id)?.let { sent ->
                val done = FinishedInk(ink)
                inkCache[sent.id] = done
                waitingInk.finished(sent.id, sent to done, now)
                continue
            }
            val pageId = model.pageId ?: continue
            val proto = toProtocol(ink, p, pageId)
            if (proto.points.isEmpty()) continue
            val done = FinishedInk(ink)
            inkCache[proto.id] = done
            waitingInk.finished(proto.id, proto to done, now)
            callbacks.onStroke(proto)
        }
        inProgress.removeFinishedStrokes(strokes.keys)
        redraw()
        snapshot.later()
    }

    private fun toProtocol(ink: InkStroke, p: Pending, pageId: String): Stroke {
        val input = StrokeInput()
        val pts = ArrayList<Point>(ink.inputs.size)
        for (i in 0 until ink.inputs.size) {
            ink.inputs.populate(i, input)
            val pressure = if (input.hasPressure) input.pressure.toDouble() else 1.0
            pts += Point(round2(input.x.toDouble()), round2(input.y.toDouble()), round3(pressure),
                callbacks.sessionTime(p.downMono + input.elapsedTimeMillis))
        }
        return Stroke(p.id, pageId, p.tool, p.color, p.width, pts)
    }

    private companion object {
        /** How far the first finger may move before a second finger no longer means pinch. */
        const val PINCH_SLOP_DP = 24f
        /** How long and how still a finger rests before the page's menu opens. */
        const val HOLD_MS = 550L
        const val TAP_SLOP_DP = 12f
        const val HOLD_SLOP_DP = 8f
        /** How near a corner of the picture in hand a touch counts as on it. */
        const val HANDLE_DP = 24f
    }

    private fun round2(v: Double) = Math.round(v * 100) / 100.0
    private fun round3(v: Double) = Math.round(v * 1000) / 1000.0
}
