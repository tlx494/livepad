package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.ImageAdd
import com.danielodea.livepad.protocol.ImageRemove
import com.danielodea.livepad.protocol.ImageUpdate
import com.danielodea.livepad.protocol.InkLayer
import com.danielodea.livepad.protocol.LayerDelete
import com.danielodea.livepad.protocol.LayerMerge
import com.danielodea.livepad.protocol.LayerRestore
import com.danielodea.livepad.protocol.LayerShow
import com.danielodea.livepad.protocol.PlacedImage
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.Stroke
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.StrokeErase

/**
 * What can be taken back on the open design. The computer keeps a stack of its own for this phone, of the
 * steps it heard live; a step is taken back in one of three ways:
 *
 * - [Way.CANCEL]: its ops have not left the phone, so they simply do not go;
 * - [Way.ASK]: the computer has the same step on top of its stack, so `undo` is sent;
 * - [Way.PLAIN]: anything else goes as ordinary ops. Ink and pictures the computer has seen erased cannot come
 *   back under their old id there, so they come back as new ones.
 */
class UndoStack(private val maxDepth: Int = 200) {
    sealed interface Action {
        val page: String?

        data class Add(val strokes: List<Stroke>, val images: List<PlacedImage> = emptyList()) : Action {
            override val page get() = strokes.firstOrNull()?.pageId ?: images.firstOrNull()?.pageId
        }

        data class Erase(val strokes: List<Stroke>, val images: List<PlacedImage> = emptyList()) : Action {
            override val page get() = strokes.firstOrNull()?.pageId ?: images.firstOrNull()?.pageId
        }

        data class Place(val before: List<PlacedImage>, val after: List<PlacedImage>) : Action {
            override val page get() = after.firstOrNull()?.pageId
        }

        data class Show(val pageId: String, val ids: List<String>, val on: Boolean) : Action {
            override val page get() = pageId
        }

        /** [moved]: the lines that were in [layer]. */
        data class Merge(val layer: InkLayer, val moved: List<String>) : Action {
            override val page get() = layer.pageId
        }

        data class DropLayer(val layer: InkLayer, val strokes: List<Stroke>) : Action {
            override val page get() = layer.pageId
        }
    }

    enum class Way { CANCEL, ASK, PLAIN }

    /**
     * What an undo or redo comes to: [ops] for this phone's own copy, and what the computer gets: nothing
     * (CANCEL; [cancel] are the ops to take out of the outbox), [times] `undo`s (ASK), or [ops] (PLAIN).
     * [again]: the ops never left, so on a redo they go out as if new.
     */
    data class Effect(val ops: List<ClientMessage>, val way: Way, val cancel: List<String> = emptyList(), val times: Int = 1, val again: Boolean = false)

    /** [ops]: ids of its messages in the outbox. [live]: the computer put it on its stack too, as [times] steps. */
    private data class Step(val action: Action, val ops: List<String>, val live: Boolean, val times: Int, val cancelled: Boolean = false)

    private val done = ArrayDeque<Step>()
    private val undone = ArrayDeque<Step>()

    /** The page the next undo or redo changes: the canvas goes there, so no line comes or goes unseen. */
    val undoPage: String? get() = done.lastOrNull()?.action?.page
    val redoPage: String? get() = undone.lastOrNull()?.action?.page

    val canUndo get() = done.isNotEmpty()
    val canRedo get() = undone.isNotEmpty()

    fun record(action: Action, ops: List<String> = emptyList(), live: Boolean = false, times: Int = 1) {
        done.addLast(Step(action, ops, live, times))
        while (done.size > maxDepth) done.removeFirst()
        undone.clear()
    }

    /**
     * The computer's stack no longer matches: changes went over in a sync, or an undo went as ordinary ops.
     * A merge the computer holds can only be undone by asking, so such steps go.
     */
    fun plain() {
        fun ArrayDeque<Step>.flat() {
            val kept = filter { !(it.live && it.action is Action.Merge) }.map { it.copy(live = false) }
            clear(); addAll(kept)
        }
        done.flat(); undone.flat()
    }

    /** [cancel]: takes ops that have not left the phone out of the outbox; false when any of them has. */
    fun undo(state: SessionState, asks: Boolean, cancel: (List<String>) -> Boolean): Effect? {
        val s = done.removeLastOrNull() ?: return null
        if (cancel(s.ops)) {
            undone.addLast(s.copy(cancelled = true, live = false))
            return Effect(inverse(s.action, state), Way.CANCEL, s.ops)
        }
        if (s.live && asks) {
            undone.addLast(s)
            return Effect(inverse(s.action, state), Way.ASK, times = s.times)
        }
        plain()
        // nothing but `undo` puts a merged layer back at a computer
        if (s.action is Action.Merge) return Effect(emptyList(), Way.PLAIN)
        val (action, ops) = afresh(s.action, inverse = true)
        undone.addLast(Step(action, emptyList(), false, 1))
        return Effect(ops, Way.PLAIN)
    }

    fun redo(state: SessionState, asks: Boolean): Effect? {
        val s = undone.removeLastOrNull() ?: return null
        if (s.cancelled) {
            done.addLast(s.copy(cancelled = false))
            return Effect(forward(s.action, state), Way.PLAIN, again = true)
        }
        if (s.live && asks) {
            done.addLast(s)
            return Effect(forward(s.action, state), Way.ASK, times = s.times)
        }
        plain()
        val (action, ops) = afresh(s.action, inverse = false)
        done.addLast(Step(action, emptyList(), false, 1))
        return Effect(ops, Way.PLAIN)
    }

    /** The ops of the step just done again went out under these ids. */
    fun resent(ops: List<String>, live: Boolean) {
        val s = done.removeLastOrNull() ?: return
        done.addLast(s.copy(ops = ops, live = live))
    }

    fun clear() {
        done.clear(); undone.clear()
    }

    private fun inverse(a: Action, state: SessionState): List<ClientMessage> = when (a) {
        is Action.Add -> remove(a.strokes, a.images)
        is Action.Erase -> add(a.strokes, a.images)
        is Action.Place -> a.after.zip(a.before).map { (now, was) -> put(now, was) }
        is Action.Show -> listOf(LayerShow(a.pageId, a.ids, !a.on))
        is Action.Merge -> listOf(LayerRestore(a.layer, a.moved))
        is Action.DropLayer -> listOf(LayerRestore(a.layer, emptyList())) + a.strokes.map { StrokeAdd(it) }
    }

    private fun forward(a: Action, state: SessionState): List<ClientMessage> = when (a) {
        is Action.Add -> add(a.strokes, a.images)
        is Action.Erase -> remove(a.strokes, a.images)
        is Action.Place -> a.before.zip(a.after).map { (was, now) -> put(was, now) }
        is Action.Show -> listOf(LayerShow(a.pageId, a.ids, a.on))
        is Action.Merge -> listOf(LayerMerge(a.layer.pageId, a.layer.id))
        is Action.DropLayer -> listOf(LayerDelete(a.layer.pageId, a.layer.id))
    }

    private fun add(strokes: List<Stroke>, images: List<PlacedImage>) = strokes.map { StrokeAdd(it) } + images.map { ImageAdd(it) }

    private fun remove(strokes: List<Stroke>, images: List<PlacedImage>): List<ClientMessage> = when {
        strokes.isNotEmpty() -> listOf(StrokeErase(strokes.map { it.id }, images.map { it.id }.ifEmpty { null }))
        else -> images.map { ImageRemove(it.id) }
    }

    private fun put(from: PlacedImage, to: PlacedImage) = Pictures.change(from, to) ?: ImageUpdate(to.id)

    /** The step as ordinary ops, with new ids for what comes back; later steps follow the new ids. */
    private fun afresh(a: Action, inverse: Boolean): Pair<Action, List<ClientMessage>> {
        val back = when (a) {
            is Action.Add -> if (inverse) null else a.strokes to a.images
            is Action.Erase -> if (inverse) a.strokes to a.images else null
            is Action.DropLayer -> if (inverse) a.strokes to emptyList() else null
            else -> null
        }
        if (back == null) return a to (if (inverse) inverse(a, EMPTY) else forward(a, EMPTY))
        val ids = HashMap<String, String>()
        val strokes = back.first.map { s -> s.copy(id = Designs.newId("st").also { ids[s.id] = it }, layerId = null) }
        val images = back.second.map { i -> i.copy(id = Designs.newId("im").also { ids[i.id] = it }) }
        rename(ids)
        val now: Action = when {
            // a deleted layer's ink comes back as new ink
            a is Action.DropLayer -> Action.Erase(strokes)
            inverse -> Action.Erase(strokes, images)
            else -> Action.Add(strokes, images)
        }
        return now to add(strokes, images)
    }

    private fun rename(ids: Map<String, String>) {
        fun s(x: List<Stroke>) = x.map { o -> ids[o.id]?.let { o.copy(id = it) } ?: o }
        fun i(x: List<PlacedImage>) = x.map { o -> ids[o.id]?.let { o.copy(id = it) } ?: o }
        fun ArrayDeque<Step>.each() {
            val all = map { st ->
                st.copy(action = when (val a = st.action) {
                    is Action.Add -> Action.Add(s(a.strokes), i(a.images))
                    is Action.Erase -> Action.Erase(s(a.strokes), i(a.images))
                    is Action.Place -> Action.Place(i(a.before), i(a.after))
                    is Action.Show -> a.copy(ids = a.ids.map { ids[it] ?: it })
                    is Action.Merge -> a.copy(moved = a.moved.map { ids[it] ?: it })
                    is Action.DropLayer -> a.copy(strokes = s(a.strokes))
                })
            }
            clear(); addAll(all)
        }
        done.each(); undone.each()
    }

    private companion object { val EMPTY = SessionState("") }
}
