package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.Protocol
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.SyncOp
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.UUID

/**
 * The computer a design lives on. [computerId] is the random id the server made once; [key] is a hash of the
 * pairing key, for designs kept before computers had ids. A design with no home lives on this phone.
 */
@Serializable
data class Home(val computerId: String? = null, val key: String? = null, val name: String? = null) {
    /** The same computer, after a new address, name or pairing key too. */
    fun same(other: Home): Boolean =
        if (computerId != null && other.computerId != null) computerId == other.computerId else key != null && key == other.key
}

/**
 * One design as this phone keeps it: everything needed to open, draw on and later sync it with no computer.
 *
 * @property there the home computer has confirmed that it holds this design
 * @property baseRev the computer's `rev` when the two last met, 0 for never
 * @property pending changes the home has not confirmed, oldest first; empty while there is no home
 * @property deletedAt when it went to the Trash
 * @property deleteTold the home knows that it was deleted
 * @property seq number of the last change in here ([DesignChange.seq])
 */
@Serializable
data class Design(
    val state: SessionState,
    val createdAt: Long,
    val changedAt: Long,
    val home: Home? = null,
    val there: Boolean = false,
    val baseRev: Long = 0,
    val pending: List<SyncOp> = emptyList(),
    val deletedAt: Long? = null,
    val deleteTold: Boolean = false,
    val seq: Long = 0,
    val version: Int = 1,
) {
    val id: String get() = state.id

    /** The same design after one more change; a change already in here does nothing. */
    fun with(c: DesignChange): Design {
        if (c.seq <= seq) return this
        val msg = runCatching { Protocol.decodeClientObject(c.op) }.getOrNull() ?: return copy(seq = c.seq)
        return copy(
            state = SessionReducer.applyOp(state, msg),
            changedAt = maxOf(changedAt, c.t),
            pending = if (c.queue) pending + SyncOp(c.id, c.t, c.op) else pending,
            seq = c.seq,
        )
    }
}

/** One change, written down the moment it is made: the whole design is written a little later. */
@Serializable
data class DesignChange(val seq: Long, val id: String, val t: Long, val op: JsonObject, val queue: Boolean) {
    constructor(seq: Long, id: String, t: Long, msg: ClientMessage, queue: Boolean) : this(seq, id, t, Protocol.encodeClientObject(msg), queue)
}

/** What the gallery needs of a design, kept beside it so that the gallery never reads whole designs. */
@Serializable
data class DesignMeta(
    val id: String,
    val title: String,
    val project: String? = null,
    val createdAt: Long,
    val changedAt: Long,
    val pageCount: Int,
    val home: Home? = null,
    val there: Boolean = false,
    val baseRev: Long = 0,
    val pending: Int = 0,
    val deletedAt: Long? = null,
    val deleteTold: Boolean = false,
    /** Nothing drawn, written or named yet. */
    val empty: Boolean = false,
    /** Which `design.json` this was made from. */
    val stamp: String = "",
) {
    companion object {
        fun of(d: Design, stamp: String = "") = DesignMeta(
            d.id, d.state.title, d.state.project?.ifBlank { null }, d.createdAt, d.changedAt, d.state.pages.size,
            d.home, d.there, d.baseRev, d.pending.count { !it.onlyLive }, d.deletedAt, d.deleteTold, !Designs.hasInk(d.state), stamp,
        )
    }
}

/** Made for the live link and useless later (a Send, the mic): it never goes in a sync push. */
val SyncOp.onlyLive: Boolean get() = (op["type"] as? JsonPrimitive)?.content in LIVE_TYPES

private val LIVE_TYPES = setOf("undo", "redo", "send", "option.refine", "option.more", "budget.extend", "live.set", "mic.state")

/** Rules about designs that need no disk and no screen. */
object Designs {
    const val TRASH_MS = 30L * 24 * 3600 * 1000

    fun newId(prefix: String): String = prefix + "_" + UUID.randomUUID().toString().replace("-", "").take(12)

    /** Something on it besides its name. */
    fun hasInk(s: SessionState): Boolean =
        s.strokes.isNotEmpty() || s.pages.size > 1 || !s.images.isNullOrEmpty() || s.segments.any { it.text.isNotBlank() } ||
            s.pages.any { !it.title.isNullOrBlank() || it.refImage != null || it.underlay != null }

    /** A path from a computer or an old file that stays inside the design's folder. */
    fun safePath(path: String): Boolean =
        path.isNotBlank() && !path.startsWith("/") && path.split('/').none { it.isBlank() || it == "." || it == ".." }

    /** Whole days until a deleted design goes for good, at least 0. */
    fun daysLeft(deletedAt: Long, now: Long): Int = maxOf(0L, (deletedAt + TRASH_MS - now + DAY - 1) / DAY).toInt()

    private const val DAY = 86_400_000L
}
