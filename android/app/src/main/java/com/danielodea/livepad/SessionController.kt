package com.danielodea.livepad

import com.danielodea.livepad.core.ClearPage
import com.danielodea.livepad.core.Design
import com.danielodea.livepad.core.DesignChange
import com.danielodea.livepad.core.Home
import com.danielodea.livepad.core.LayerList
import com.danielodea.livepad.core.Layers
import com.danielodea.livepad.core.Pictures
import com.danielodea.livepad.core.SyncRules
import com.danielodea.livepad.data.CarryOver
import com.danielodea.livepad.data.DesignLibrary
import com.danielodea.livepad.net.SyncEngine
import com.danielodea.livepad.net.Syncer
import com.danielodea.livepad.protocol.ImageAdd
import com.danielodea.livepad.protocol.ImageRemove
import com.danielodea.livepad.protocol.LayerDelete
import com.danielodea.livepad.protocol.LayerMerge
import com.danielodea.livepad.protocol.LayerShow
import com.danielodea.livepad.protocol.PageContent
import com.danielodea.livepad.protocol.PageDuplicate
import com.danielodea.livepad.protocol.PageMove
import com.danielodea.livepad.protocol.PageRestore
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.SessionClosed
import com.danielodea.livepad.protocol.SessionFollow
import com.danielodea.livepad.protocol.MicOff
import com.danielodea.livepad.protocol.ReviewOpen
import com.danielodea.livepad.protocol.ReviewVerdict
import com.danielodea.livepad.core.ReviewSets
import com.danielodea.livepad.core.ShowRule
import com.danielodea.livepad.core.Verdict
import java.util.concurrent.Future
import com.danielodea.livepad.core.LatestThrottle
import com.danielodea.livepad.core.RemoteInk
import com.danielodea.livepad.core.ToolPrefs
import com.danielodea.livepad.core.MicHint
import com.danielodea.livepad.core.MicNote
import com.danielodea.livepad.core.MicRoute
import com.danielodea.livepad.core.micOffNote
import com.danielodea.livepad.core.OfflineStatus
import com.danielodea.livepad.core.RefSwitch
import com.danielodea.livepad.protocol.BudgetExtend
import com.danielodea.livepad.protocol.NoteAdd
import com.danielodea.livepad.protocol.RefPushed
import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.core.SessionReducer
import com.danielodea.livepad.core.UndoStack
import com.danielodea.livepad.data.Settings
import com.danielodea.livepad.net.LivePadClient
import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.LiveSet
import com.danielodea.livepad.protocol.MicState
import com.danielodea.livepad.protocol.NoticeMsg
import com.danielodea.livepad.protocol.OptionPick
import com.danielodea.livepad.protocol.OptionMore
import com.danielodea.livepad.protocol.OptionRefine
import com.danielodea.livepad.protocol.SliderValue
import com.danielodea.livepad.protocol.SteerCustom
import com.danielodea.livepad.protocol.SteerLock
import com.danielodea.livepad.protocol.SteerRemove
import com.danielodea.livepad.protocol.SteerReset
import com.danielodea.livepad.protocol.SteerSet
import com.danielodea.livepad.protocol.SteerUse
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.PageAdd
import com.danielodea.livepad.protocol.Presence
import com.danielodea.livepad.protocol.Segment
import com.danielodea.livepad.protocol.SelectionRemove
import com.danielodea.livepad.protocol.TranscriptPartial
import com.danielodea.livepad.protocol.StrokeProgress
import com.danielodea.livepad.protocol.StrokeProgressMsg
import com.danielodea.livepad.protocol.OpMsg
import com.danielodea.livepad.protocol.PageDelete
import com.danielodea.livepad.protocol.PageRename
import com.danielodea.livepad.protocol.PageSelect
import com.danielodea.livepad.protocol.Redo
import com.danielodea.livepad.protocol.Round
import com.danielodea.livepad.protocol.Selection
import com.danielodea.livepad.protocol.SelectionAdd
import com.danielodea.livepad.protocol.Send
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.StateMsg
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.StrokeErase
import com.danielodea.livepad.protocol.TranscriptAdd
import com.danielodea.livepad.protocol.TranscriptEdit
import com.danielodea.livepad.protocol.Undo
import com.danielodea.livepad.protocol.XY
import com.danielodea.livepad.core.LocalSession
import com.danielodea.livepad.net.ConnState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.withContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.util.UUID

enum class ToolKind { PEN, HIGHLIGHTER, ERASER, EXAMINE }

data class ToolState(val tool: ToolKind = ToolKind.PEN, val colorIndex: Int = 0, val widthIndex: Float = 1f) {
    /** The colour this tool draws in. The highlighter keeps its own; the picked pen colour does not apply to it. */
    fun inkColor(pens: List<String>, highlighter: String): String = if (tool == ToolKind.HIGHLIGHTER) highlighter else pens[colorIndex]

    /** Examine needs a computer: with none paired, the pen is in hand instead. */
    fun usable(paired: Boolean): ToolState = if (!paired && tool == ToolKind.EXAMINE) copy(tool = ToolKind.PEN) else this

    /** A colour or a width is for drawing: picking one with the eraser or Examine in hand takes up the pen. */
    private fun drawing() = if (tool == ToolKind.ERASER || tool == ToolKind.EXAMINE) ToolKind.PEN else tool
    fun withColor(i: Int) = copy(colorIndex = i, tool = drawing())
    fun withWidth(i: Float) = copy(widthIndex = i, tool = drawing())
}

/** [note]: why the mic is not listening, shown on its button until closed. [by]: who makes the words while it is on. */
data class MicUi(val on: Boolean = false, val level: Double = 0.0, val hint: MicHint = MicHint.NONE, val note: MicNote? = null, val by: MicRoute? = null)

/** What a tapped control was missing: a paired computer, or speech-to-text. Logged (LivePadApp); the control itself says it on screen. */
enum class Need { COMPUTER, SPEECH }

/** App-scoped session model: applies local ops optimistically, sends them, folds in server messages. */
class SessionController(
    private val scope: CoroutineScope,
    val client: LivePadClient,
    private val settings: Settings,
    /** Every design on this phone; the open one lives here and is written through it. */
    private val library: DesignLibrary,
    private val syncer: Syncer,
    /** Carries the old app's one drawing over, the first time. Blocks. */
    private val carryOver: () -> CarryOver.Result,
    /** The name of a new design: when it was made. */
    private val dateTitle: (Long) -> String,
) : DesignLibrary.Open {
    private val _state = MutableStateFlow<SessionState?>(null)

    /** The session as the screens show it: transcript lines emptied by an edit are hidden. */
    val state: StateFlow<SessionState?> = _state.map { it?.let(SessionReducer::withoutRemovedSegments) }
        .stateIn(scope, SharingStarted.Eagerly, null)

    private val _tools = MutableStateFlow(ToolState())
    val tools: StateFlow<ToolState> = _tools

    private val undoStack = UndoStack()
    private val _undoRedo = MutableStateFlow(false to false)
    val undoRedo: StateFlow<Pair<Boolean, Boolean>> = _undoRedo

    private val _notices = MutableSharedFlow<String>(extraBufferCapacity = 16)
    val notices: SharedFlow<String> = _notices

    val mic = MutableStateFlow(MicUi())

    /** A page the AI pushed while he was drawing: shown as a chip until tapped. */
    private val _pendingRef = MutableStateFlow<String?>(null)
    val pendingRef: StateFlow<String?> = _pendingRef

    // Pen activity, for the ref.pushed idle rule. Set from the canvas on the main thread.
    @Volatile var penDown = false
    @Volatile var lastStrokeEndMono: Long? = null

    var clientId: String = ""
        private set

    /** Aspect (w/h) of the canvas view, for new pages. */
    @Volatile var canvasAspect: Double = 0.75

    // ----- round 2 (P): local mode -----
    /** True while a computer is paired (it may still be offline). False = local mode: the phone alone. */
    private val _paired = MutableStateFlow(false)
    val paired: StateFlow<Boolean> = _paired

    /** The open design lives on the paired computer (options, the AI and history work once it answers). */
    val homed: StateFlow<Boolean> get() = _homed
    private val _homed = MutableStateFlow(false)

    /** Puts down the picture in hand (ui/PictureHand.kt) before the design leaves the screen. */
    @Volatile var putDown: (() -> Unit)? = null

    /** Where the open design lives: a computer, or null for this phone. */
    private val _home = MutableStateFlow<Home?>(null)
    val home: StateFlow<Home?> = _home

    /** Options, AI analysis and history work: paired and connected. */
    val computerReady: StateFlow<Boolean> = combine(_paired, client.conn) { p, c -> p && c == ConnState.CONNECTED }
        .stateIn(scope, SharingStarted.Eagerly, false)

    /** Who makes words of the sound: the computer while it is there and has speech-to-text, else this phone (round 4 U). */
    val micRoute: StateFlow<MicRoute> = combine(_paired, client.conn, _state) { p, c, st ->
        MicRoute.of(p && c == ConnState.CONNECTED, st?.speechAvailable)
    }.stateIn(scope, SharingStarted.Eagerly, MicRoute.PHONE)

    val computerListens: Boolean get() = micRoute.value == MicRoute.COMPUTER

    private val _needs = MutableSharedFlow<Need>(extraBufferCapacity = 8)
    val needs: SharedFlow<Need> = _needs

    fun needed(n: Need) { _needs.tryEmit(n) }

    /** Guards the open design: [_state], [base], [seq] and the outbox change together. */
    private val lock = Any()

    /** The open design as it was opened or last synced; its state and waiting ops are in [_state] and the outbox. */
    private var base: Design? = null
    private var seq = 0L
    private var changedAt = 0L

    /** A page being copied at the computer: it opens when it is there. */
    private var awaitedPage: String? = null

    private val loaded = CompletableDeferred<Unit>()

    init {
        library.open = this
        scope.launch {
            withContext(Dispatchers.IO) { start() }
            loaded.complete(Unit)
            // every change is written down at once (local()); the whole design follows when the pen rests
            @OptIn(kotlinx.coroutines.FlowPreview::class)
            _state.debounce(SAVE_DEBOUNCE_MS).collect { saveNow() }
        }
        // a pick, or a picture put there from elsewhere: kept on the phone at once, so it is there without the computer
        scope.launch {
            _state.map { st -> st?.let { it.id to SyncRules.paths(it) } }.distinctUntilChanged().collect { now ->
                val (id, _) = now ?: return@collect
                if (client.isJoined) withContext(Dispatchers.IO) { runCatching { syncer.picturesOf(id) } }
            }
        }
        scope.launch {
            val saved = ToolPrefs.decode(settings.tool(), COLORS, WIDTHS)
            _tools.value = ToolState(runCatching { ToolKind.valueOf(saved.tool) }.getOrDefault(ToolKind.PEN), saved.colorIndex, saved.widthIndex)
            toolsLoaded = true
        }
        scope.launch {
            client.messages.collect { (design, msg) ->
                if (msg is StateMsg) { joined(msg); return@collect }
                if (msg is SessionClosed) { closedThere(msg); return@collect }
                if (msg is SessionFollow) { follow(msg.sessionId); return@collect }
                if (msg is ReviewOpen) { _reviews.tryEmit(msg); return@collect }
                if (msg is MicOff) { if (mic.value.on) micOffNote(msg.why, client.mono() - touchedAt)?.let(_micEnded::tryEmit); return@collect }
                if (design != _state.value?.id) return@collect
                if (msg is NoticeMsg) _notices.tryEmit(msg.text)
                if (msg is StrokeProgressMsg) { onRemoteProgress(msg); return@collect }
                if (msg is OpMsg && msg.op is StrokeAdd) { remoteInk.finished((msg.op as StrokeAdd).stroke.id); remoteInkChanged() }
                synchronized(lock) { _state.value = _state.value?.let { SessionReducer.apply(it, msg) } }
                if (msg is RefPushed) onRefPushed(msg.page.id)
                val op = (msg as? OpMsg)?.op
                if (op != null && msg.by != clientId) changedAt = System.currentTimeMillis()
                if (op is PageDuplicate && op.newId == awaitedPage) { awaitedPage = null; selectPage(op.newId) }
            }
        }
    }

    // ----- the open design -----

    override val id: String? get() = synchronized(lock) { base?.id }

    override fun read(): Design? = synchronized(lock) { snapshot() }

    private fun snapshot(): Design? {
        val b = base ?: return null
        return b.copy(state = _state.value ?: b.state, pending = client.outbox.pending(), seq = seq, changedAt = changedAt)
    }

    /** A sync or the gallery changes the open design. */
    override fun change(f: (Design) -> Design): Future<*>? {
        var left: Design? = null
        val saved = synchronized(lock) {
            val was = snapshot() ?: return null
            val d = f(was)
            if (d == was) return null
            take(d)
            client.outbox.settle(d.pending)
            // ops went over in one push: the computer has no undo steps of them
            if (d.baseRev != was.baseRev) scope.launch { undoStack.plain(); refreshUndo() }
            if (d.deletedAt != null && was.deletedAt == null) left = d
            library.saveSoon(d)
        }
        left?.let { d -> scope.launch { openNext(d.id) } }
        return saved
    }

    private fun take(d: Design) {
        base = d
        seq = d.seq
        changedAt = d.changedAt
        _state.value = d.state
        _home.value = d.home
        _homed.value = d.home != null && syncer.computer.value?.same(d.home) == true
    }

    private fun start() {
        val carried = carryOver()
        library.load()
        val at = (carried as? CarryOver.Result.Carried)?.id ?: library.store.note(OPEN)
        val d = at?.let { library.store.get(it) }?.takeIf { it.deletedAt == null }
            ?: newest(null)?.let { library.store.get(it) } ?: blank()
        show(d)
    }

    private fun newest(but: String?) = library.items.value.orEmpty().filter { it.deletedAt == null && it.id != but }.maxByOrNull { it.changedAt }?.id

    private fun blank(aspect: Double = canvasAspect): Design {
        val now = System.currentTimeMillis()
        val d = Design(LocalSession.fresh(aspect).copy(title = dateTitle(now)), now, now)
        return (syncer.computer.value?.takeIf { _paired.value }?.let { SyncRules.settleAt(d, it) } ?: d).also { library.add(it) }
    }

    /** [d] comes on screen. The one before it has been written. */
    private fun show(d: Design) {
        library.store.putNote(OPEN, d.id)
        synchronized(lock) {
            take(d)
            client.outbox.restore(d.pending)
            undoStack.clear()
        }
        awaitedPage = null
        _pendingRef.value = null
        refreshUndo()
    }

    /** Open a design of the gallery. Suspends until it is on screen; false when it cannot be read. */
    suspend fun openDesign(id: String): Boolean {
        loaded.await()
        putDown?.invoke()
        if (id == this.id) return true
        val d = withContext(Dispatchers.IO) {
            library.still {
                saveNow()?.get()
                val d = library.store.get(id)?.takeIf { it.deletedAt == null } ?: return@still null
                // a design level with the computer needs only a hello; ops wait until its state is here
                val quick = d.there && d.pending.isEmpty() && d.home != null && syncer.computer.value?.same(d.home) == true
                val asked = quick && client.rejoin(d.id)
                show(d)
                if (!asked) client.restart()
                d
            }
        }
        // what the last design still had waiting
        if (d != null) syncer.others { joinedId() }
        return d != null
    }

    private fun joinedId() = id.takeIf { client.conn.value == ConnState.CONNECTED || client.conn.value == ConnState.CONNECTING }

    /** The open design went to the Trash: the next one, or a blank page. */
    private suspend fun openNext(gone: String) {
        val next = newest(gone) ?: withContext(Dispatchers.IO) { blank().id }
        openDesign(next)
    }

    /** A blank design, open. With [picture], one picture large on it. */
    suspend fun newDesign(picture: ByteArray? = null): Boolean {
        loaded.await()
        val id = withContext(Dispatchers.IO) { blank().id }
        if (!openDesign(id)) return false
        if (picture != null) {
            val im = newPicture(picture, large = true) ?: return false
            placePicture(im)
        }
        return true
    }

    /** The computer's state of the open design, on joining it. */
    private fun joined(msg: StateMsg) {
        val c = syncer.computer.value
        val other = msg.state.id != id
        synchronized(lock) {
            val was = if (other) null else snapshot()
            val now = System.currentTimeMillis()
            val d = was ?: library.store.get(msg.state.id) ?: Design(msg.state, now, now, c)
            val st = SyncRules.joined(d, msg.state)
            take(d.copy(state = st, there = true, baseRev = msg.state.rev, home = d.home ?: c))
            if (other) { client.outbox.clear(); undoStack.clear(); library.store.putNote(OPEN, st.id) }
        }
        refreshUndo()
        if (foreground) client.sendNow(Presence(true))
        saveNow()
        sendPictures()
        syncer.others { joinedId() }
    }

    /** The open design was deleted at its computer, which names the one to go on with (the client has joined it). */
    private fun closedThere(msg: SessionClosed) {
        if (msg.sessionId != id) return
        val t = System.currentTimeMillis()
        val d = synchronized(lock) { snapshot()?.copy(deletedAt = t, deleteTold = true).also { base = null } } ?: return
        library.saveSoon(d)
        _closed.tryEmit(d.state.title)
    }

    /** He opened another design on the computer: the same one here. One this phone never had comes with the computer's state. */
    private suspend fun follow(next: String) {
        if (next == id || openDesign(next)) return
        putDown?.invoke()
        withContext(Dispatchers.IO) { library.still { saveNow()?.get(); client.rejoin(next) } }
    }

    // ----- pictures put up for him (round 7) -----
    private val _reviews = MutableSharedFlow<ReviewOpen>(extraBufferCapacity = 4)
    val reviews: SharedFlow<ReviewOpen> = _reviews

    /** The pen is down or just was, or he is talking: nothing may change under his hand. */
    val busy: Boolean get() = penDown || mic.value.on || lastStrokeEndMono?.let { client.mono() - it < ShowRule.PEN_REST_MS } == true

    /** How long the pen has rested, ms; 0 while it is down or the mic is on. */
    val stillFor: Long get() = if (penDown || mic.value.on) 0 else lastStrokeEndMono?.let { client.mono() - it } ?: Long.MAX_VALUE

    /**
     * Brings a set of pictures on screen, at [pageId], or at the first one he has said nothing about when he has
     * dealt with that. The design is new to this phone, so the computer must answer first. False when it did not
     * within [timeoutMs].
     */
    suspend fun openReview(sessionId: String, setId: String, pageId: String?, timeoutMs: Long = 60_000): Boolean {
        loaded.await()
        val until = client.mono() + timeoutMs
        var asked = 0L
        while (true) {
            val st = _state.value
            val at = st?.takeIf { it.id == sessionId }?.let { ReviewSets.openAt(it, setId, pageId) }
            if (at != null) { if (at != st.currentPageId) selectPage(at); return true }
            if (client.mono() >= until) return false
            // asked again now and then: the link may have dropped in between
            if (client.mono() - asked > 4000 && (client.conn.value == ConnState.CONNECTED || library.store.get(sessionId) != null)) { asked = client.mono(); follow(sessionId) }
            else if (client.apart.value && asked == 0L) { asked = client.mono(); syncSoon() }
            delay(100)
        }
    }

    /** His answer to a picture; the same one again takes it back. */
    fun setVerdict(pageId: String, v: Verdict?) {
        local(ReviewVerdict(pageId, v?.wire, client.sessionTime(client.mono())))
    }

    /** The computer wants this mic off: it hears the same voice (round 6), or nobody uses it (round 8). The mic service ends itself. */
    private val _micEnded = MutableSharedFlow<MicNote>(extraBufferCapacity = 1)
    val micEnded: SharedFlow<MicNote> = _micEnded

    /** When a pen or finger last did something in the app. */
    @Volatile private var touchedAt = 0L

    fun touched() { touchedAt = client.mono() }

    /** Title of the open design when it was deleted at the computer. */
    private val _closed = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val closed: SharedFlow<String> = _closed

    /** Write the open design now. */
    fun saveNow(): Future<*>? = synchronized(lock) { snapshot()?.let { library.saveSoon(it) } }

    // ----- the computer -----

    /** The computer this phone is paired with, for HTTP calls. */
    @Volatile var pairing: Pairing? = null
        private set

    /** Pair with (or reconnect to) a computer. Designs keep their homes; net/Syncer.kt decides what goes over. */
    fun connect(pairing: Pairing) {
        // the screen came back (Back and open again): a link that is up stays up, and the mic with it
        if (this.pairing == pairing && client.conn.value == ConnState.CONNECTED) return
        this.pairing = pairing
        _paired.value = true
        scope.launch {
            loaded.await()
            clientId = settings.clientId()
            syncer.clientId = clientId
            syncer.pairedWith(pairing)
            refreshHomed()
            client.start(LivePadClient.Target(pairing, clientId) { p ->
                val (join, list) = syncer.meet(p, { id }, ::openInstead)
                refreshHomed()
                if (join == null) syncer.others(list) { null }
                join
            })
        }
    }

    /** A blank page gives way to a design of the computer. Off the main thread, with nothing joined yet. */
    private fun openInstead(id: String) { library.still { library.store.get(id)?.let { show(it) } } }

    private fun refreshHomed() {
        _home.value = synchronized(lock) { base?.home }
        _homed.value = _home.value?.let { syncer.computer.value?.same(it) } == true
    }

    /** The pairing was removed (Forget this computer): every design stays, and still knows where it lives. */
    fun disconnect() {
        pairing = null
        _paired.value = false
        client.stop()
        syncer.pairedWith(null)
        refreshHomed()
        saveNow()
    }

    /** Bring everything level now, if the computer is there (the gallery opened, or something changed in it). */
    fun syncSoon() {
        if (!_paired.value) return
        if (client.conn.value == ConnState.CONNECTED || client.apart.value) syncer.others { joinedId() }
    }

    /** After an answer about another computer, or a design that was given a home: start from the beginning. */
    fun rejoin() = client.restart()

    private var sending: Job? = null

    /** Pictures first, then the ops that were waiting behind them. */
    private fun sendPictures() {
        val id = id ?: return
        if (client.conn.value != ConnState.CONNECTED || sending?.isActive == true) return
        sending = scope.launch {
            withContext(Dispatchers.IO) { runCatching { syncer.picturesOf(id) } }
            client.flush()
            if (client.outbox.blocked()) { delay(UPLOAD_AGAIN_MS); sending = null; sendPictures() }
        }
    }

    /** True with no computer paired: the call is dropped. The control that made it says why (ui/local/NeedsComputer.kt). */
    private fun needsComputer(): Boolean = !_paired.value

    /** For the screens that live on the computer (history). */
    fun requireComputer(): Boolean = !needsComputer()

    /** Image source for a page's reference picture. */
    fun pictureUrl(state: SessionState, page: Page): String? = imageUrl(state, page.refImage)

    /** Image source for a picture of a design: the file on this phone, else the computer's. */
    fun imageUrl(state: SessionState, path: String?): String? {
        path ?: return null
        library.store.file(state.id, path)?.takeIf { it.exists() }?.let { return "file://" + it.absolutePath }
        if (LocalSession.isLocalPicture(path) || !_homed.value) return null
        return (client.address ?: pairing)?.imageUrl(state.id, path)
    }

    /** A change by his hand: on screen, written down, and kept for the computer if the design has one. Returns the op's id. */
    private fun local(msg: ClientMessage): String? {
        val op: String?
        synchronized(lock) {
            val st = _state.value ?: return null
            _state.value = SessionReducer.applyOp(st, msg)
            op = record(msg, queue = base?.home != null)
        }
        if (op != null) client.flush()
        return op
    }

    /** On screen and written down, but nothing the computer is told (it does the same itself, or never heard of it). */
    private fun hereOnly(ops: List<ClientMessage>) {
        synchronized(lock) {
            for (m in ops) {
                _state.value = SessionReducer.applyOp(_state.value ?: return, m)
                record(m, queue = false)
            }
        }
    }

    private fun record(msg: ClientMessage, queue: Boolean): String? {
        val t = client.sessionTime(client.mono())
        val op = if (queue) client.outbox.enqueue(msg, t) else null
        if (msg !is PageSelect) changedAt = System.currentTimeMillis()
        base?.let { library.append(it.id, DesignChange(++seq, op ?: "here", t, msg, queue)) }
        return op
    }

    private fun refreshUndo() {
        _undoRedo.value = undoStack.canUndo to undoStack.canRedo
    }

    /** The computer puts what goes out now on its undo stack for this phone. */
    private val live: Boolean get() = client.isJoined

    private fun step(a: UndoStack.Action, ops: List<String?>, times: Int = 1) {
        undoStack.record(a, ops.filterNotNull(), live, times)
        refreshUndo()
    }

    fun currentPageId(): String? = _state.value?.currentPageId

    // ----- tools (remembered across restarts) -----
    @Volatile private var toolsLoaded = false

    private fun setTools(t: ToolState) {
        _tools.value = t
        if (toolsLoaded) scope.launch { settings.setTool(ToolPrefs(t.tool.name, t.colorIndex, t.widthIndex).encode()) }
    }

    fun setTool(t: ToolKind) = setTools(_tools.value.copy(tool = t))
    fun setColor(i: Int) = setTools(_tools.value.withColor(i))
    fun setWidth(i: Float) = setTools(_tools.value.withWidth(i))

    private fun onRefPushed(pageId: String) {
        // among pictures he is looking at, a new one never takes the place of the one he is thinking about
        val looking = _state.value?.let { ReviewSets.current(it) } != null
        if (!looking && RefSwitch.canSwitch(penDown, lastStrokeEndMono, client.mono())) {
            _pendingRef.value = null
            selectPage(pageId)
        } else {
            _pendingRef.value = pageId
        }
    }

    fun openPendingRef() {
        val id = _pendingRef.value ?: return
        _pendingRef.value = null
        selectPage(id)
    }

    // ----- strokes -----
    fun addStroke(stroke: Stroke) {
        lastStrokeEndMono = client.mono()
        showNewest(stroke.pageId)
        step(UndoStack.Action.Add(listOf(stroke)), listOf(local(StrokeAdd(stroke))))
    }

    /** Ink he cannot see would look like a broken pen: drawing into new ink that is switched off switches it on, as the computer does. */
    private fun showNewest(pageId: String) {
        val top = Layers.newest(_state.value ?: return, pageId)
        if (top.hidden == true) hereOnly(listOf(LayerShow(pageId, listOf(top.id), true)))
    }

    /** Lines, and for "Clear page" its pictures, as one step. */
    fun eraseStrokes(ids: List<String>, images: List<String> = emptyList()) {
        val st = _state.value ?: return
        val gone = st.strokes.filter { it.id in ids }
        val off = st.images.orEmpty().filter { it.id in images }
        if (gone.isEmpty() && off.isEmpty()) return
        val op = local(StrokeErase(gone.map { it.id }, off.map { it.id }.ifEmpty { null }))
        step(UndoStack.Action.Erase(gone, off), listOf(op))
    }

    private fun showPage(id: String?) {
        val st = _state.value ?: return
        if (id != null && id != st.currentPageId && st.pages.any { it.id == id }) selectPage(id)
    }

    /** The computer can be asked: it has heard everything, in order. */
    private val asks: Boolean get() = client.isJoined && client.outbox.toSend().isEmpty()

    fun undo() {
        showPage(undoStack.undoPage)
        val st = _state.value ?: return
        val e = undoStack.undo(st, asks) { ops -> base?.home == null || client.outbox.cancel(ops) } ?: return
        come(e, Undo(clientId))
    }

    fun redo() {
        showPage(undoStack.redoPage)
        val e = undoStack.redo(_state.value ?: return, asks) ?: return
        come(e, Redo(clientId))
    }

    private fun come(e: UndoStack.Effect, ask: ClientMessage) {
        when (e.way) {
            UndoStack.Way.ASK -> { hereOnly(e.ops); repeat(e.times) { client.sendNow(ask) } }
            UndoStack.Way.CANCEL -> { hereOnly(e.ops); saveNow() }
            UndoStack.Way.PLAIN -> {
                val ops = e.ops.map { local(it) }
                if (e.again) undoStack.resent(ops.filterNotNull(), live)
            }
        }
        refreshUndo()
    }

    // ----- pages -----
    /** A new page after [after], or at the end. */
    fun addPage(after: String? = null) {
        val st = _state.value ?: return
        val page = Page(newId("pg"), canvasAspect)
        local(PageAdd(page))
        val at = st.pages.indexOfFirst { it.id == after }
        if (at >= 0 && at < st.pages.size - 1) local(PageMove(page.id, at + 1))
        local(PageSelect(page.id))
    }

    fun selectPage(id: String) { local(PageSelect(id)) }

    /** Empty title clears it. */
    fun renamePage(id: String, title: String) { local(PageRename(id, title)) }

    /** One place earlier (-1) or later (1), or to any [index]. */
    fun movePage(id: String, index: Int) { local(PageMove(id, index.coerceIn(0, (_state.value?.pages?.size ?: 1) - 1))) }

    /**
     * A copy right after the page, open. The computer copies it when it is there (the same ids on both sides);
     * apart, it goes as an ordinary page with its ink and pictures.
     */
    fun duplicatePage(id: String) {
        val st = _state.value ?: return
        val at = st.pages.indexOfFirst { it.id == id }.takeIf { it >= 0 } ?: return
        val to = newId("pg")
        if (asks) { awaitedPage = to; client.send(PageDuplicate(id, to)); return }
        local(PageAdd(st.pages[at].copy(id = to, review = null)))
        local(PageMove(to, at + 1))
        val ink = Layers.shownInk(st, id)
        (ink.old + ink.fresh).forEach { local(StrokeAdd(it.copy(id = newId("st"), pageId = to, layerId = null))) }
        Layers.shownImages(st, id).forEach { local(ImageAdd(it.copy(id = newId("im"), pageId = to))) }
        local(PageSelect(to))
        // dozens of ops: taking them back one line at a time would be no undo, deleting the page is
        undoStack.plain()
    }

    /** A deleted page, as Undo needs it. [blank]: the empty page that took the place of the only one. */
    class DeletedPage internal constructor(internal val design: String, internal val content: PageContent, internal val blank: String?, internal val ops: List<String>)

    fun deletePage(id: String): DeletedPage? {
        val st = _state.value ?: return null
        val content = SessionReducer.pageContent(st, id) ?: return null
        val blank = if (st.pages.size == 1) Page(newId("pg"), st.pages[0].aspect) else null
        val ops = listOfNotNull(blank?.let { local(PageAdd(it)) }, local(PageDelete(id)))
        return DeletedPage(st.id, content, blank?.id, ops)
    }

    fun restorePage(p: DeletedPage) {
        if (p.design != id) return
        val back = PageRestore(p.content.page.id, p.content)
        if (base?.home == null || client.outbox.cancel(p.ops)) {
            hereOnly(listOfNotNull(back, p.blank?.takeIf { blankStill(it) }?.let { PageDelete(it) }))
            saveNow()
        } else {
            local(back)
            p.blank?.takeIf { blankStill(it) }?.let { local(PageDelete(it)) }
        }
        local(PageSelect(p.content.page.id))
    }

    private fun blankStill(id: String): Boolean {
        val c = SessionReducer.pageContent(_state.value ?: return false, id) ?: return false
        return c.strokes.isEmpty() && c.images.isNullOrEmpty() && c.page.title == null && c.page.underlay == null && c.page.refImage == null
    }

    // ----- placed pictures -----
    /** A picture file taken into the open design, ready to be placed on the open page. Null when it is no picture. */
    suspend fun newPicture(bytes: ByteArray, at: Pair<Double, Double>? = null, n: Int = 0, large: Boolean = false): PlacedImage? {
        val st = _state.value ?: return null
        val page = st.pages.firstOrNull { it.id == st.currentPageId } ?: return null
        return withContext(Dispatchers.IO) {
            val opts = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
            android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
            if (opts.outWidth <= 0 || opts.outHeight <= 0) return@withContext null
            val ext = if (SyncEngine.mime(bytes) == "image/png") "png" else "jpg"
            val path = LocalSession.PICTURE_PREFIX + newId("pic") + "." + ext
            if (!library.store.putFile(st.id, path, bytes)) return@withContext null
            val pageH = 1000 / page.aspect
            val (w, h) = Pictures.firstSize(opts.outWidth, opts.outHeight, pageH, large)
            val (x, y) = Pictures.firstPlace(at, n, pageH)
            PlacedImage(newId("im"), page.id, path, x, y, w, h, 0.0, Pictures.topZ(st.images.orEmpty().filter { it.pageId == page.id }) + n, client.sessionTime(client.mono()))
        }
    }

    fun placePicture(im: PlacedImage) {
        step(UndoStack.Action.Add(emptyList(), listOf(im)), listOf(local(ImageAdd(im))))
        sendPictures()
    }

    /** Its new place, size, turn or height in the pile; several at once are one step. */
    fun changePictures(after: List<PlacedImage>) {
        val st = _state.value ?: return
        val pairs = after.mapNotNull { now -> st.images?.firstOrNull { it.id == now.id }?.let { was -> Pictures.change(was, now)?.let { Triple(was, now, it) } } }
        if (pairs.isEmpty()) return
        step(UndoStack.Action.Place(pairs.map { it.first }, pairs.map { it.second }), pairs.map { local(it.third) }, times = pairs.size)
    }

    fun stepPicture(id: String, dir: Int) {
        val st = _state.value ?: return
        val im = st.images?.firstOrNull { it.id == id } ?: return
        changePictures(Pictures.step(Layers.shownImages(st, im.pageId), id, dir))
    }

    fun removePicture(id: String) {
        val im = _state.value?.images?.firstOrNull { it.id == id } ?: return
        step(UndoStack.Action.Erase(emptyList(), listOf(im)), listOf(local(ImageRemove(id))))
    }

    fun duplicatePicture(id: String): PlacedImage? {
        val st = _state.value ?: return null
        val im = st.images?.firstOrNull { it.id == id } ?: return null
        val (x, y) = Pictures.firstPlace(im.x to im.y, 1, 1000 / (st.pages.firstOrNull { it.id == im.pageId }?.aspect ?: 0.75))
        val copy = im.copy(id = newId("im"), x = x, y = y, z = Pictures.topZ(st.images.filter { it.pageId == im.pageId }), t = client.sessionTime(client.mono()))
        placePicture(copy)
        return copy
    }

    // ----- layers (decision 12) -----
    fun showLayers(ids: List<String>, on: Boolean, pageId: String? = null) {
        val page = pageId ?: currentPageId() ?: return
        if (ids.isEmpty()) return
        step(UndoStack.Action.Show(page, ids, on), listOf(local(LayerShow(page, ids, on))))
    }

    fun mergeLayer(id: String) {
        val st = _state.value ?: return
        val page = st.currentPageId
        val layers = Layers.of(st, page)
        val layer = layers.dropLast(1).firstOrNull { it.id == id } ?: return
        val moved = st.strokes.filter { it.pageId == page && Layers.layerIdOf(layers, it) == id }.map { it.id }
        step(UndoStack.Action.Merge(layer, moved), listOf(local(LayerMerge(page, id))))
    }

    fun deleteLayer(id: String) {
        val st = _state.value ?: return
        val page = st.currentPageId
        val layers = Layers.of(st, page)
        val layer = layers.firstOrNull { it.id == id } ?: return
        val strokes = st.strokes.filter { it.pageId == page && Layers.layerIdOf(layers, it) == id }
        if (strokes.isEmpty() && layer == layers.last()) return
        step(UndoStack.Action.DropLayer(layer, strokes), listOf(local(LayerDelete(page, id))))
    }

    /** "Clear old ink" and "Show old ink". */
    fun switchOldInk() {
        val st = _state.value ?: return
        val sw = LayerList.oldInk(st, st.currentPageId) ?: return
        showLayers(sw.ids, sw.on)
    }

    /** Ink other clients are drawing now; the canvas draws it from [remoteStrokes]. */
    private val remoteInk = RemoteInk()
    private var remotePrune: Job? = null

    /** Called when remote ink changes (the canvas invalidates). */
    @Volatile var onRemoteInk: (() -> Unit)? = null

    fun remoteStrokes(pageId: String?): List<Stroke> = remoteInk.strokes(pageId)

    private fun remoteInkChanged() = onRemoteInk?.invoke()

    private fun onRemoteProgress(m: StrokeProgressMsg) {
        remoteInk.progress(m, client.mono())
        remoteInkChanged()
        if (remotePrune?.isActive != true) remotePrune = scope.launch {
            while (!remoteInk.isEmpty()) {
                delay(1000)
                if (remoteInk.prune(client.mono())) remoteInkChanged()
            }
        }
    }

    /** Points of the stroke being drawn, for the Mac (not queued: dropped while offline). */
    fun strokeProgress(msg: StrokeProgress) { client.sendNow(msg) }

    @Volatile private var foreground = false

    /** The app came to the front (true) or left it (false). Not queued; sent again on each join while in front. */
    fun presence(active: Boolean) {
        foreground = active
        if (!active) putDown?.invoke()
        client.sendNow(Presence(active))
        if (active) client.wake()
        if (!active) saveNow()
    }

    // ----- examine -----
    fun removeSelection(id: String) { local(SelectionRemove(id)) }

    fun addSelection(polygon: List<XY>, t0: Long, t1: Long) {
        val pageId = currentPageId() ?: return
        local(SelectionAdd(Selection(newId("sel"), pageId, polygon, t0, t1)))
    }

    // ----- options, transcript, live -----
    fun tapOption(optionId: String) {
        val st = _state.value ?: return
        val page = st.pages.firstOrNull { it.id == st.currentPageId }
        local(if (page?.underlay?.optionId == optionId) OptionPick(null) else OptionPick(optionId, SessionReducer.DEFAULT_UNDERLAY_OPACITY))
    }

    private val opacityThrottle = LatestThrottle<OptionPick>(OPACITY_INTERVAL_MS)
    private var opacityFlush: Job? = null

    /**
     * Changes the current page's underlay opacity (0..1): drawn at once, sent at most every
     * [OPACITY_INTERVAL_MS] while a slider moves, and the last value always goes out.
     */
    fun setUnderlayOpacity(opacity: Float) {
        val st = _state.value ?: return
        val page = st.pages.firstOrNull { it.id == st.currentPageId } ?: return
        val optionId = page.underlay?.optionId ?: return
        val msg = OptionPick(optionId, Math.round(opacity.coerceIn(0f, 1f) * 100) / 100.0)
        synchronized(lock) { _state.value = SessionReducer.applyOp(_state.value ?: st, msg) }
        opacityThrottle.offer(msg, client.mono())?.let { local(it) }
        if (opacityFlush?.isActive != true) {
            opacityFlush = scope.launch {
                delay(OPACITY_INTERVAL_MS)
                opacityThrottle.flush()?.let { local(it) }
            }
        }
    }

    /** Takes the option off the current page. */
    fun clearUnderlay() { local(OptionPick(null)) }

    /**
     * Puts an option from the history under the ink (an ordinary `option.pick`). Its round is kept in the
     * local state (in time order, so the strip still shows the newest round) so the underlay can be drawn.
     */
    fun pickOption(optionId: String, round: Round?) {
        synchronized(lock) {
            val st = _state.value ?: return
            if (round != null && st.rounds.none { it.id == round.id }) _state.value = st.copy(rounds = (st.rounds + round).sortedBy { it.t })
        }
        val st = _state.value ?: return
        val page = st.pages.firstOrNull { it.id == st.currentPageId }
        val image = round?.options?.firstOrNull { it.id == optionId }?.image
        local(OptionPick(optionId, page?.underlay?.opacity ?: SessionReducer.DEFAULT_UNDERLAY_OPACITY, image))
    }

    /** Everything he put on a page, its pictures too: one op, one undo step. */
    fun clearPage(pageId: String? = null) {
        val st = _state.value ?: return
        val page = pageId ?: st.currentPageId
        eraseStrokes(ClearPage.strokeIds(st, page), ClearPage.imageIds(st, page))
    }

    fun refineOption(optionId: String) { if (!needsComputer()) client.send(OptionRefine(optionId)) }

    /** "One more" beside the options. */
    fun oneMore() { if (!needsComputer()) client.send(OptionMore) }

    // ----- sliders (round 5 Q): the open page's -----
    private fun steer(op: (String) -> ClientMessage) { currentPageId()?.let { local(op(it)) } }
    fun steerChange(value: Int) = steer { SteerSet(it, change = value) }
    fun steerSlider(id: String, value: Int) = steer { SteerSet(it, slider = SliderValue(id, value)) }
    fun steerLock(id: String, locked: Boolean) = steer { SteerLock(it, id, locked) }
    fun steerReset(id: String) = steer { SteerReset(it, id) }
    fun steerUse(menuId: String, replace: String?) = steer { SteerUse(it, menuId, replace) }
    fun steerRemove(id: String) = steer { SteerRemove(it, id) }
    /** The AI gives his words two ends; the slider is there when it has. */
    fun steerCustom(text: String) = steer { SteerCustom(it, newId("sl"), text) }

    fun addNote(text: String, startedMono: Long) {
        if (text.isBlank()) return
        if (computerReady.value) { local(NoteAdd(newId("note"), text.trim(), client.sessionTime(startedMono))); return }
        // round 4 (U): with no computer the note is a transcript line kept on the phone
        val t = client.sessionTime(startedMono)
        phoneSegment(Segment(LocalSession.newSegmentId(), text.trim(), final = true, src = "typed", t0 = t, t1 = t))
    }

    /** A transcript line made on this phone (said to it, or typed with no computer): shown and kept like the computer's. */
    fun phoneSegment(said: Segment) {
        // it stays with the page it began on
        val seg = said.copy(pageId = said.pageId ?: _state.value?.let { st -> st.segments.firstOrNull { it.id == said.id }?.pageId ?: st.currentPageId })
        if (seg.final) { local(TranscriptAdd(seg)); return }
        synchronized(lock) { _state.value = _state.value?.let { SessionReducer.apply(it, TranscriptPartial(seg)) } }
    }

    fun extendBudget(aud: Double) { if (!needsComputer()) client.send(BudgetExtend(aud)) }
    fun editTranscript(segmentId: String, text: String) { local(TranscriptEdit(segmentId, text)) }
    fun setLive(on: Boolean) { if (!needsComputer()) local(LiveSet(on)) }
    /** Offline, Send waits with the strokes (the lane says so); tapping it again does not ask twice. */
    fun sendForAnalysis() {
        if (needsComputer() || OfflineStatus.sendWaits(client.outbox.toSend())) return
        client.send(Send())
    }

    /** The mic went on or off; [note] says why when it went off by itself. The computer hears of it only when it listens. */
    fun micChanged(on: Boolean, note: MicNote? = null) {
        mic.value = MicUi(on = on, note = note)
        if (!on && computerReady.value) client.send(MicState(false))
    }

    fun micHeardBy(who: MicRoute) { mic.value = mic.value.copy(by = who) }

    /** The sound goes to the computer from now on. */
    fun micOnComputer() { if (mic.value.on) client.send(MicState(true)) }

    fun micNote(note: MicNote?) { mic.value = mic.value.copy(note = note) }

    fun newStrokeId() = newId("st")

    companion object {
        const val SAVE_DEBOUNCE_MS = 1500L
        private const val UPLOAD_AGAIN_MS = 5000L
        /** Note in the design store: which design is on screen. */
        private const val OPEN = "open"
        const val OPACITY_INTERVAL_MS = 120L
        const val COLORS = 6
        const val WIDTHS = 3
    }

    private fun newId(prefix: String) = prefix + "_" + UUID.randomUUID().toString().replace("-", "").take(12)
}
