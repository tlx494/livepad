package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.ImageAdd
import com.danielodea.livepad.protocol.ImageRemove
import com.danielodea.livepad.protocol.ImageUpdate
import com.danielodea.livepad.protocol.LayerDelete
import com.danielodea.livepad.protocol.LayerMerge
import com.danielodea.livepad.protocol.LayerShow
import com.danielodea.livepad.protocol.NoteAdd
import com.danielodea.livepad.protocol.OptionPick
import com.danielodea.livepad.protocol.PageAdd
import com.danielodea.livepad.protocol.PageDelete
import com.danielodea.livepad.protocol.PageDuplicate
import com.danielodea.livepad.protocol.PageMove
import com.danielodea.livepad.protocol.PageRename
import com.danielodea.livepad.protocol.ReviewVerdict
import com.danielodea.livepad.protocol.PageRestore
import com.danielodea.livepad.protocol.PageSelect
import com.danielodea.livepad.protocol.SelectionAdd
import com.danielodea.livepad.protocol.SelectionRemove
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.SessionUpdate
import com.danielodea.livepad.protocol.SteerCustom
import com.danielodea.livepad.protocol.SteerLock
import com.danielodea.livepad.protocol.SteerRemove
import com.danielodea.livepad.protocol.SteerReset
import com.danielodea.livepad.protocol.SteerSet
import com.danielodea.livepad.protocol.SteerUse
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.StrokeErase
import com.danielodea.livepad.protocol.SyncOp
import com.danielodea.livepad.protocol.TranscriptAdd
import com.danielodea.livepad.protocol.TranscriptEdit

/**
 * The open design's changes that its computer has not confirmed, in order, each with an id and a time of its
 * own. Joined, they go over the socket and leave when the computer says them back; after time apart they go in
 * one sync push (net/SyncEngine.kt), which takes each id once. Nothing is ever dropped for being old.
 */
class Outbox {
    data class Entry(val id: String, val t: Long, val msg: ClientMessage, val sent: Boolean)

    private val entries = ArrayList<Entry>()

    @Synchronized fun enqueue(msg: ClientMessage, t: Long = System.currentTimeMillis(), id: String = Designs.newId("op")): String {
        entries.add(Entry(id, t, msg, false))
        return id
    }

    /** Waiting to go, in order. */
    @Synchronized fun toSend(): List<ClientMessage> = entries.filter { !it.sent }.map { it.msg }

    /** Sent, not said back yet. */
    @Synchronized fun unacked(): List<ClientMessage> = entries.filter { it.sent }.map { it.msg }

    /** What can go over the socket now: nothing overtakes a picture that still has to be uploaded. */
    @Synchronized fun ready(): List<Entry> = entries.filter { !it.sent }.takeWhile { localPicture(it.msg) == null }

    /** A picture that holds up the rest until it is at the computer. */
    @Synchronized fun blocked(): Boolean = entries.any { localPicture(it.msg) != null }

    @Synchronized fun markSent(ids: Collection<String>) {
        val set = ids.toSet()
        for (i in entries.indices.reversed()) {
            val e = entries[i]
            if (e.id !in set) continue
            if (key(e.msg) == null) entries.removeAt(i) else entries[i] = e.copy(sent = true)
        }
    }

    /** The computer said it back. One of a kind that repeats (a picture moved twice) takes only the first off. */
    @Synchronized fun onEcho(op: ClientMessage) {
        // an erase is said back with the lines that were still there, and its pictures one by one
        if (op is StrokeErase) entries.removeAll { e -> e.sent && e.msg is StrokeErase && e.msg.ids.any { it in op.ids } }
        if (op is ImageRemove) entries.removeAll { e -> e.sent && e.msg is StrokeErase && e.msg.ids.isEmpty() && op.id in e.msg.images.orEmpty() }
        val k = key(op) ?: return
        if (repeats(op)) entries.indexOfFirst { it.sent && key(it.msg) == k }.let { if (it >= 0) entries.removeAt(it) }
        else entries.removeAll { key(it.msg) == k }
    }

    /** Takes back changes that have not left the phone. False, and nothing happens, when any of them has. */
    @Synchronized fun cancel(ids: List<String>): Boolean {
        if (ids.isEmpty() || ids.any { id -> entries.none { it.id == id && !it.sent } }) return false
        entries.removeAll { it.id in ids }
        return true
    }

    /** Drops entries whose effect the server state already shows (the server drops duplicate ids silently). */
    @Synchronized fun reconcile(state: SessionState) {
        val strokeIds = state.strokes.mapTo(HashSet()) { it.id }
        val pageIds = state.pages.mapTo(HashSet()) { it.id }
        val selIds = state.selections.mapTo(HashSet()) { it.id }
        val imageIds = state.images.orEmpty().mapTo(HashSet()) { it.id }
        val segIds = state.segments.mapTo(HashSet()) { it.id }
        // only what went out can have arrived; "already gone" about a line this phone adds further down means nothing
        entries.removeAll { e ->
            when (val m = e.msg) {
                is StrokeAdd -> m.stroke.id in strokeIds
                is StrokeErase -> e.sent && m.ids.none { it in strokeIds } && m.images.orEmpty().none { it in imageIds }
                is PageAdd -> m.page.id in pageIds
                is SelectionAdd -> m.selection.id in selIds
                is ImageAdd -> m.image.id in imageIds
                is ImageRemove -> e.sent && m.id !in imageIds
                is TranscriptAdd -> m.segment.id in segIds
                is PageDelete -> e.sent && m.pageId !in pageIds
                is SelectionRemove -> e.sent && m.id !in selIds
                // the newest tap wins there: an older one is never said back
                is ReviewVerdict -> e.sent && (state.pages.firstOrNull { it.id == m.pageId }?.review?.verdictT ?: 0) >= m.t
                is PageRename -> e.sent && state.pages.firstOrNull { it.id == m.pageId }?.let { (it.title ?: "") == m.title } ?: true
                else -> false
            }
        }
    }

    /** A new connection: what was sent and never said back goes again. */
    @Synchronized fun onReconnect() {
        for (i in entries.indices) entries[i] = entries[i].copy(sent = false)
    }

    @Synchronized fun size() = entries.size

    /** Everything in here, to be kept with the design. */
    @Synchronized fun pending(): List<SyncOp> = entries.map { SyncOp(it.id, it.t, it.msg) }

    /** After a sync: exactly [ops] are left, some of them changed. Call under the lock that [enqueue] is called under. */
    @Synchronized fun settle(ops: List<SyncOp>) {
        val was = entries.associateBy { it.id }
        val now = ops.mapNotNull { o -> o.message()?.let { m -> Entry(o.id, o.t, m, was[o.id]?.sent == true) } }
        entries.clear()
        entries.addAll(now)
    }

    /** A design was opened: what it had waiting. */
    @Synchronized fun restore(ops: List<SyncOp>) {
        entries.clear()
        ops.forEach { o -> o.message()?.let { entries.add(Entry(o.id, o.t, it, false)) } }
    }

    @Synchronized fun clear() = entries.clear()

    companion object {
        /** The file on this phone an op needs at the computer first, or null. */
        fun localPicture(m: ClientMessage): String? = (m as? ImageAdd)?.image?.image?.takeIf { LocalSession.isLocalPicture(it) }

        private fun repeats(m: ClientMessage) = m is ImageUpdate || m is LayerShow || m is PageMove || m is SteerSet ||
            m is SteerLock || m is SteerReset || m is SteerUse || m is SteerRemove || m is SteerCustom || m is OptionPick || m is PageSelect

        /** Identity of an op as the computer says it back, or null for one that goes out once and is forgotten. */
        fun key(msg: ClientMessage): String? = when (msg) {
            is StrokeAdd -> "stroke.add:${msg.stroke.id}"
            is StrokeErase -> "stroke.erase:${(msg.ids + msg.images.orEmpty()).sorted().joinToString(",")}"
            is PageAdd -> "page.add:${msg.page.id}"
            is PageSelect -> "page.select:${msg.pageId}"
            is SelectionAdd -> "selection.add:${msg.selection.id}"
            is ImageAdd -> "image.add:${msg.image.id}"
            is ImageUpdate -> "image.update:${msg.id}"
            is ImageRemove -> "image.remove:${msg.id}"
            is LayerShow -> "layer.show:${msg.pageId}:${msg.on}"
            is LayerMerge -> "layer.merge:${msg.id}"
            is LayerDelete -> "layer.delete:${msg.id}"
            is PageMove -> "page.move:${msg.pageId}"
            is PageRestore -> "page.restore:${msg.pageId}"
            is PageDuplicate -> "page.duplicate:${msg.newId}"
            is SteerSet -> "steer.set:${msg.pageId}"
            is SteerLock -> "steer.lock:${msg.pageId}:${msg.id}"
            is SteerReset -> "steer.reset:${msg.pageId}:${msg.id}"
            is SteerUse -> "steer.use:${msg.pageId}:${msg.menuId}"
            is SteerRemove -> "steer.remove:${msg.pageId}:${msg.id}"
            is SteerCustom -> "steer.custom:${msg.pageId}"
            is TranscriptAdd -> "transcript.add:${msg.segment.id}"
            is TranscriptEdit -> "transcript.edit:${msg.segmentId}:${msg.text}"
            is OptionPick -> "option.pick:${msg.optionId}"
            is NoteAdd -> "note.add:${msg.id}"
            is PageRename -> "page.rename:${msg.pageId}:${msg.title}"
            is PageDelete -> "page.delete:${msg.pageId}"
            is ReviewVerdict -> "review.verdict:${msg.pageId}:${msg.t}"
            is SelectionRemove -> "selection.remove:${msg.id}"
            is SessionUpdate -> "session.update:${msg.title}:${msg.project}:${msg.autoTitle}"
            else -> null
        }
    }
}
