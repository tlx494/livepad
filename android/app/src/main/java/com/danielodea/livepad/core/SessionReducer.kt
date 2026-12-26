package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.BudgetMsg
import com.danielodea.livepad.protocol.ClaudeMsg
import com.danielodea.livepad.protocol.ClaudeStatus
import com.danielodea.livepad.protocol.GpuMsg
import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.IntentsMsg
import com.danielodea.livepad.protocol.LiveSet
import com.danielodea.livepad.protocol.OpMsg
import com.danielodea.livepad.protocol.Option
import com.danielodea.livepad.protocol.OptionFailed
import com.danielodea.livepad.protocol.OptionPick
import com.danielodea.livepad.protocol.OptionReady
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.PageAdd
import com.danielodea.livepad.protocol.PageSelect
import com.danielodea.livepad.protocol.RefPushed
import com.danielodea.livepad.protocol.Round
import com.danielodea.livepad.protocol.RoundStarted
import com.danielodea.livepad.protocol.Segment
import com.danielodea.livepad.protocol.Selection
import com.danielodea.livepad.protocol.ServerMessage
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.StateMsg
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.StrokeErase
import com.danielodea.livepad.protocol.SelectionAdd
import com.danielodea.livepad.protocol.TranscriptAdd
import com.danielodea.livepad.protocol.TranscriptEdit
import com.danielodea.livepad.protocol.TranscriptFinal
import com.danielodea.livepad.protocol.TranscriptPartial
import com.danielodea.livepad.protocol.Underlay
import com.danielodea.livepad.protocol.PageDelete
import com.danielodea.livepad.protocol.PageRename
import com.danielodea.livepad.protocol.Review
import com.danielodea.livepad.protocol.ReviewMsg
import com.danielodea.livepad.protocol.ReviewVerdict
import com.danielodea.livepad.protocol.SelectionRemove
import com.danielodea.livepad.protocol.SessionUpdate
import com.danielodea.livepad.protocol.SettingsMsg
import com.danielodea.livepad.protocol.ImageAdd
import com.danielodea.livepad.protocol.ImageRemove
import com.danielodea.livepad.protocol.ImageUpdate
import com.danielodea.livepad.protocol.LayerDelete
import com.danielodea.livepad.protocol.LayerMerge
import com.danielodea.livepad.protocol.LayerRestore
import com.danielodea.livepad.protocol.LayerShow
import com.danielodea.livepad.protocol.PageContent
import com.danielodea.livepad.protocol.PageDuplicate
import com.danielodea.livepad.protocol.PageMove
import com.danielodea.livepad.protocol.PageRestore
import com.danielodea.livepad.protocol.SteerLock
import com.danielodea.livepad.protocol.SteerMsg
import com.danielodea.livepad.protocol.SteerRemove
import com.danielodea.livepad.protocol.SteerReset
import com.danielodea.livepad.protocol.SteerSet
import com.danielodea.livepad.protocol.SteerUse

/** Pure state updates. Every op applies idempotently by id, so local echoes and resends are harmless. */
object SessionReducer {
    /** Round 5: the picked picture is drawn at full strength (it was 0.5). */
    const val DEFAULT_UNDERLAY_OPACITY = 1.0

    fun apply(state: SessionState, msg: ServerMessage): SessionState = when (msg) {
        is StateMsg -> msg.state
        is OpMsg -> applyOp(state, msg.op).let { if (msg.rev != null) it.copy(rev = msg.rev) else it }
        is TranscriptPartial -> upsertSegment(state, msg.segment.copy(final = false))
        is TranscriptFinal -> upsertSegment(state, msg.segment.copy(final = true))
        is RoundStarted -> state.copy(rounds = state.rounds.filter { it.id != msg.round.id } + msg.round)
        is OptionReady -> updateOption(state, msg.roundId, msg.option.id) { msg.option }
        is OptionFailed -> updateOption(state, msg.roundId, msg.optionId) { it?.copy(status = "failed") }
        is IntentsMsg -> state.copy(intents = msg.intents)
        is BudgetMsg -> state.copy(budget = msg.budget)
        is RefPushed -> {
            val pages = if (state.pages.any { it.id == msg.page.id }) {
                state.pages.map { if (it.id == msg.page.id) msg.page else it }
            } else state.pages + msg.page
            state.copy(pages = pages)
        }
        is GpuMsg -> state.copy(gpu = msg.state, gpuEtaMs = if (msg.state == "warming") msg.etaMs else null)
        is SettingsMsg -> state.copy(settings = msg.settings)
        is SteerMsg -> Steers.put(state, msg.steer)
        is ReviewMsg -> {
            val joined = if (msg.setId == null || msg.n == null) state
            else state.copy(pages = state.pages.map { if (it.id == msg.pageId && it.review == null) it.copy(review = Review(msg.setId, msg.n)) else it })
            patchReview(joined, msg.pageId) { r ->
                r.copy(saved = msg.saved ?: r.saved, ai = msg.ai ?: r.ai, pending = if (msg.pending == null) r.pending else true.takeIf { msg.pending })
            }
        }
        is ClaudeMsg -> state.copy(claude = ClaudeStatus(msg.state, msg.text, msg.t))
        else -> state
    }

    fun applyOp(state: SessionState, op: ClientMessage): SessionState = when (op) {
        is StrokeAdd ->
            if (state.strokes.none { it.id == op.stroke.id }) state.copy(strokes = state.strokes + op.stroke)
            // round 5: this phone's own line comes back with the layer the server put it in
            else if (op.stroke.layerId == null || state.strokes.any { it.id == op.stroke.id && it.layerId == op.stroke.layerId }) state
            else state.copy(strokes = state.strokes.map { if (it.id == op.stroke.id) it.copy(layerId = op.stroke.layerId) else it })
        is StrokeErase -> {
            val ids = op.ids.toSet()
            state.copy(strokes = state.strokes.filter { it.id !in ids }, images = if (op.images.isNullOrEmpty()) state.images else state.images?.filter { it.id !in op.images })
        }
        is PageAdd ->
            if (state.pages.any { it.id == op.page.id }) state else state.copy(pages = state.pages + op.page)
        is PageSelect -> if (state.pages.any { it.id == op.pageId }) state.copy(currentPageId = op.pageId) else state
        is SelectionAdd ->
            if (state.selections.any { it.id == op.selection.id }) state
            else state.copy(selections = state.selections + op.selection)
        is TranscriptEdit -> state.copy(segments = state.segments.map {
            when {
                it.id != op.segmentId -> it
                // v1.1: an emptied segment is removed from use (kept, hidden, ignored by generation)
                op.text.isBlank() -> it.copy(text = "", words = emptyList(), edited = true)
                else -> it.copy(text = op.text, edited = true)
            }
        })
        is TranscriptAdd ->
            if (state.segments.any { it.final && it.id == op.segment.id }) state else upsertSegment(state, op.segment.copy(final = true))
        is OptionPick -> {
            val target = op.pageId ?: state.currentPageId
            val layer = op.layer
            val st = if (layer != null && layer.pageId == target && state.pages.any { it.id == target }) Layers.open(state, layer) else state
            st.copy(pages = st.pages.map { if (it.id == target) pickOn(st, it, op) else it })
        }
        is LiveSet -> state.copy(live = op.on)
        is PageRename -> state.copy(pages = state.pages.map {
            if (it.id == op.pageId) it.copy(title = op.title.ifEmpty { null }) else it
        })
        is PageDelete -> deletePage(state, op.pageId)
        is SessionUpdate -> state.copy(
            title = op.title?.takeIf { it.isNotBlank() } ?: state.title,
            autoTitle = op.autoTitle ?: if (op.title.isNullOrBlank()) state.autoTitle else false,
            project = when (op.project) { null -> state.project; "" -> null; else -> op.project },
        )
        is ImageAdd ->
            if (state.pages.none { it.id == op.image.pageId } || state.images.orEmpty().any { it.id == op.image.id }) state
            else state.copy(images = state.images.orEmpty() + op.image)
        is ImageUpdate -> state.copy(images = state.images?.map { i ->
            if (i.id != op.id) i
            else i.copy(x = op.x ?: i.x, y = op.y ?: i.y, w = op.w ?: i.w, h = op.h ?: i.h, rot = op.rot ?: i.rot, z = op.z ?: i.z)
        })
        is ImageRemove -> state.copy(images = state.images?.filter { it.id != op.id })
        is SteerSet, is SteerLock, is SteerReset, is SteerUse, is SteerRemove -> Steers.apply(state, op)
        is LayerShow, is LayerMerge, is LayerDelete, is LayerRestore -> Layers.apply(state, op)
        is PageRestore -> op.content?.let { putPage(state, it) } ?: state
        is PageDuplicate -> op.content?.let { putPage(state, it) } ?: state
        is PageMove -> state.pages.firstOrNull { it.id == op.pageId }?.let { page ->
            val rest = state.pages - page
            val at = op.index.coerceIn(0, rest.size)
            state.copy(pages = rest.take(at) + page + rest.drop(at))
        } ?: state
        is ReviewVerdict -> patchReview(state, op.pageId) { it.copy(verdict = op.verdict, verdictT = op.t.takeIf { op.verdict != null }) }
        is SelectionRemove -> state.copy(selections = state.selections.filter { it.id != op.id })
        else -> state
    }

    /** Round 7: change what a picture of a set carries; other pages have nothing to change. */
    private fun patchReview(state: SessionState, pageId: String, f: (Review) -> Review): SessionState =
        state.copy(pages = state.pages.map { p -> if (p.id == pageId && p.review != null) p.copy(review = f(p.review)) else p })

    private fun pickOn(state: SessionState, page: Page, op: OptionPick): Page {
        val id: String = op.optionId ?: return page.copy(underlay = null)
        val u = page.underlay
        // same option again: opacity only (v1.1)
        if (u != null && u.optionId == id) {
            return page.copy(underlay = u.copy(opacity = op.opacity ?: u.opacity, image = op.image ?: u.image))
        }
        val image = op.image ?: findOption(state, id)?.image
        return page.copy(underlay = Underlay(id, op.opacity ?: DEFAULT_UNDERLAY_OPACITY, image))
    }

    /** v1.1 page.delete: never the last page; drops the page's strokes and selections; rounds stay (server history). */
    private fun deletePage(state: SessionState, pageId: String): SessionState {
        val i = state.pages.indexOfFirst { it.id == pageId }
        if (i < 0 || state.pages.size <= 1) return state
        val pages = state.pages.filter { it.id != pageId }
        val current = if (state.currentPageId == pageId) pages[minOf(i, pages.size - 1)].id else state.currentPageId
        return state.copy(
            pages = pages,
            currentPageId = current,
            strokes = state.strokes.filter { it.pageId != pageId },
            selections = state.selections.filter { it.pageId != pageId },
            images = state.images?.filter { it.pageId != pageId },
            layers = state.layers?.filter { it.pageId != pageId },
            steers = state.steers?.filter { it.pageId != pageId },
        )
    }

    /** Round 5: put a whole page in at its place, unless the page is there. */
    private fun putPage(state: SessionState, c: PageContent): SessionState {
        val id = c.page.id
        if (state.pages.any { it.id == id }) return state
        val at = c.index.coerceIn(0, state.pages.size)
        val st = state.copy(
            pages = state.pages.take(at) + c.page + state.pages.drop(at),
            strokes = state.strokes.filter { it.pageId != id } + c.strokes,
            layers = if (c.layers == null) state.layers else state.layers.orEmpty().filter { it.pageId != id } + c.layers,
            images = if (c.images == null) state.images else state.images.orEmpty().filter { it.pageId != id } + c.images,
        )
        return c.steer?.let { Steers.put(st, it) } ?: st
    }

    /** Round 5: everything on a page, for a page.restore or page.duplicate made with no computer there. */
    fun pageContent(state: SessionState, pageId: String): PageContent? {
        val index = state.pages.indexOfFirst { it.id == pageId }
        if (index < 0) return null
        return PageContent(
            page = state.pages[index],
            index = index,
            strokes = state.strokes.filter { it.pageId == pageId },
            layers = state.layers?.filter { it.pageId == pageId }?.ifEmpty { null },
            images = state.images?.filter { it.pageId == pageId }?.ifEmpty { null },
            steer = Steers.of(state, pageId),
        )
    }

    /** Segments emptied by `transcript.edit` (kept with empty text) are hidden from the screens. */
    fun withoutRemovedSegments(state: SessionState): SessionState =
        if (state.segments.none { removed(it) }) state else state.copy(segments = state.segments.filter { !removed(it) })

    private fun removed(s: Segment) = s.edited == true && s.text.isBlank()

    private fun upsertSegment(state: SessionState, seg: Segment): SessionState {
        // Drop any partial (only one live partial at a time) and any older copy of this segment.
        val kept = state.segments.filter { it.final && it.id != seg.id }
        return state.copy(segments = kept + seg)
    }

    private fun updateOption(state: SessionState, roundId: String, optionId: String, f: (Option?) -> Option?): SessionState {
        val rounds = state.rounds.map { r ->
            if (r.id != roundId) r
            else if (r.options.any { it.id == optionId }) r.copy(options = r.options.mapNotNull { if (it.id == optionId) f(it) else it })
            else f(null)?.let { r.copy(options = r.options + it) } ?: r
        }
        return state.copy(rounds = rounds)
    }

    /** Options of the current page's newest round. */
    fun newestOptions(state: SessionState): List<Option> = newestRound(state)?.options.orEmpty()

    fun newestRound(state: SessionState): Round? = state.rounds.lastOrNull { it.pageId == state.currentPageId }

    fun roundOf(state: SessionState, optionId: String): Round? =
        state.rounds.lastOrNull { r -> r.options.any { it.id == optionId } }

    fun findOption(state: SessionState, optionId: String): Option? =
        state.rounds.asReversed().firstNotNullOfOrNull { r -> r.options.firstOrNull { it.id == optionId } }

    fun newestSelection(state: SessionState, pageId: String): Selection? =
        state.selections.filter { it.pageId == pageId }.maxByOrNull { it.t1 }
}
