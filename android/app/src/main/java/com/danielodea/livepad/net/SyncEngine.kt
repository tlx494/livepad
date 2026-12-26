package com.danielodea.livepad.net

import com.danielodea.livepad.core.Design
import com.danielodea.livepad.core.DesignMeta
import com.danielodea.livepad.core.Home
import com.danielodea.livepad.core.LocalSession
import com.danielodea.livepad.core.Outbox
import com.danielodea.livepad.core.SyncRules
import com.danielodea.livepad.core.onlyLive
import com.danielodea.livepad.protocol.SessionSummary
import com.danielodea.livepad.protocol.SyncList
import com.danielodea.livepad.protocol.SyncOp
import com.danielodea.livepad.protocol.SyncPush
import kotlinx.serialization.Serializable

/** The designs as the sync sees them. All calls block; changes to the open design are folded in safely. */
interface DesignAccess {
    fun metas(): List<DesignMeta>
    fun design(id: String): Design?
    /** Change a design and write it down before returning. Null when there is none. */
    fun update(id: String, f: (Design) -> Design): Design?
    fun add(d: Design)
    fun readPicture(id: String, path: String): ByteArray?
    fun hasPicture(id: String, path: String): Boolean
    fun putPicture(id: String, path: String, bytes: ByteArray)
    /** Deleted here for good; the computer may still have it in its Trash. */
    fun forgotten(): List<Forgotten>
    fun forgottenTold(id: String)
}

/** [told]: its home had already heard that it was deleted. */
@Serializable data class Forgotten(val id: String, val home: Home, val t: Long, val baseRev: Long = 0, val told: Boolean = false)

/**
 * Brings the designs whose home is one computer level with it. Every step is written down on the phone before
 * the next one starts and can be repeated, so being cut off anywhere costs only the time.
 */
class SyncEngine(private val api: SyncApi, private val designs: DesignAccess, private val clientId: String, private val computer: Home, private val log: (String) -> Unit = {}) {
    /** [skip]: designs the live link looks after. [turn] runs the work on one design. */
    fun all(list: SyncList, turn: (() -> Unit) -> Unit = { it() }, skip: (String) -> Boolean = { false }) {
        for (f in designs.forgotten()) if (f.home.same(computer)) {
            val there = list.sessions.any { it.id == f.id }
            // taken out of the Trash there, or changed there after this phone last saw it: it comes back
            val stays = there && (f.told || api.delete(f.id, f.baseRev, list.computerId) == SyncApi.Delete.CHANGED)
            if (!stays) api.forget(f.id)
            designs.forgottenTold(f.id)
        }
        val here = designs.metas().associateBy { it.id }
        val gone = designs.forgotten().mapTo(HashSet()) { it.id }
        // newest first: what he looks at first is level first
        for (s in list.sessions.sortedByDescending { it.changedAt }) {
            if (s.id in here || s.id in gone || skip(s.id)) continue
            turn { guarded(s.id) { pull(s.id, s) } }
        }
        for (m in here.values.sortedByDescending { it.changedAt }) {
            if (m.home?.same(computer) == true && !skip(m.id)) turn { if (!skip(m.id)) guarded(m.id) { one(m.id, list) } }
        }
    }

    /** One design that the computer will not take must not hold up the others. */
    private fun guarded(id: String, f: () -> Unit) = try { f() } catch (e: HttpError) {
        if (e.code == 401 || e.code == 403) throw e
        log("sync $id: ${e.message}")
    }

    fun one(id: String, list: SyncList) {
        val m = designs.metas().firstOrNull { it.id == id } ?: return
        if (m.home?.same(computer) != true) return
        val remote = list.sessions.firstOrNull { it.id == id }
        val gone = list.deleted.firstOrNull { it.id == id }
        val step = SyncRules.step(m, remote, gone)
        if (step != SyncRules.Step.NONE) log("sync $id: $step")
        when (step) {
            SyncRules.Step.NONE -> pictures(id)
            SyncRules.Step.CREATE -> {
                // it was there and is nowhere now: as if it had never been
                if (m.there) designs.update(id) { SyncRules.settleAt(it, it.home!!) }
                send(id)
            }
            SyncRules.Step.PUSH -> send(id)
            SyncRules.Step.PULL -> pull(id, remote)
            SyncRules.Step.TO_TRASH -> designs.update(id) { it.copy(deletedAt = gone!!.t, deleteTold = true) }
            SyncRules.Step.BACK -> { designs.update(id) { it.copy(deletedAt = null, deleteTold = false) }; pull(id, remote) }
            SyncRules.Step.SETTLED -> designs.update(id) { it.copy(deleteTold = true) }
            SyncRules.Step.RESTORE -> {
                val back = api.restore(id)
                // gone for good there: this phone's copy is all there is
                designs.update(id) { if (back) it.copy(deleteTold = false) else SyncRules.settleAt(it, it.home!!) }
                send(id)
                // its rev moved on with the restore; unseen, the next delete here would look like a change there
                if (back) pull(id, remote)
            }
            SyncRules.Step.DELETE -> delete(id, remote)
        }
    }

    private fun delete(id: String, remote: SessionSummary?) {
        val d = designs.design(id) ?: return
        when (api.delete(id, d.baseRev, computer.computerId!!)) {
            // changed there since: the change wins over the delete
            SyncApi.Delete.CHANGED -> { designs.update(id) { it.copy(deletedAt = null) }; send(id); pull(id, remote) }
            SyncApi.Delete.OTHER_COMPUTER -> Unit
            SyncApi.Delete.DONE -> {
                designs.update(id) { it.copy(deleteTold = true) }
                val late = d.pending.filter { !it.onlyLive }
                // into the Trash with it, so taking it out again there has everything
                if (d.there && late.isNotEmpty()) api.push(id, SyncPush(clientId, computer.computerId, d.baseRev, null, SyncRules.beforePictures(late)))
                designs.update(id) { x -> x.copy(pending = x.pending.filter { p -> late.none { it.id == p.id } }) }
            }
        }
    }

    /** Everything this phone has for the computer, and then everything the computer has for this phone. */
    fun send(id: String) {
        // what he draws meanwhile goes in the next turn; what is left after a few waits for the next sync
        repeat(MAX_TURNS) {
            val d = designs.design(id) ?: return
            if (!d.there) {
                if (!push(id, d, SyncRules.beforePictures(d.pending.filter { !it.onlyLive }), create = true)) return
            } else {
                for (path in SyncRules.toUpload(d)) upload(id, path)
                val ready = designs.design(id)!!
                val ops = ready.pending.filter { !it.onlyLive }
                if (ops.isEmpty()) { references(id); pictures(id); return }
                if (!push(id, ready, ops, create = false)) return
            }
        }
    }

    /** False when the design does not go on from here. */
    private fun push(id: String, d: Design, ops: List<SyncOp>, create: Boolean): Boolean {
        val p = SyncPush(clientId, computer.computerId!!, d.baseRev, if (create) LocalSession.toImport(d.state) else null, ops)
        when (val r = api.push(id, p)) {
            is SyncApi.Push.Ok -> {
                val taken = ops.mapTo(HashSet()) { it.id }
                designs.update(id) { SyncRules.met(it, r.result.state, r.result.rev, taken) }
                return true
            }
            is SyncApi.Push.Gone -> {
                val taken = ops.mapTo(HashSet()) { it.id }
                designs.update(id) { x -> x.copy(deletedAt = r.t, deleteTold = true, pending = x.pending.filter { it.id !in taken }) }
            }
            SyncApi.Push.OtherComputer -> log("sync $id: refused, not its home")
            SyncApi.Push.Missing -> designs.update(id) { SyncRules.settleAt(it, it.home!!) }
        }
        return false
    }

    /** One placed picture up; the design then knows it by the computer's name for it. */
    fun upload(id: String, path: String) {
        val bytes = designs.readPicture(id, path)
        if (bytes == null) {
            // the file is lost: without it the rest would wait for ever
            log("sync $id: no file for $path")
            designs.update(id) { x -> x.copy(pending = x.pending.filter { o -> Outbox.localPicture(o.message() ?: return@filter true) != path }) }
            return
        }
        val to = api.upload(id, bytes, mime(bytes))
        designs.putPicture(id, to, bytes)
        designs.update(id) { SyncRules.uploaded(it, path, to) }
    }

    private fun references(id: String) {
        val d = designs.design(id) ?: return
        for (p in d.state.pages) {
            val from = p.refImage?.takeIf { LocalSession.isLocalPicture(it) } ?: continue
            val bytes = designs.readPicture(id, from) ?: continue
            val to = api.putRef(id, p.id, bytes, mime(bytes)).refImage ?: continue
            designs.putPicture(id, to, bytes)
            designs.update(id) { SyncRules.uploaded(it, from, to) }
        }
    }

    private fun pull(id: String, remote: SessionSummary?) {
        val s = api.get(id) ?: return
        val at = remote?.changedAt?.takeIf { it > 0 } ?: System.currentTimeMillis()
        val known = designs.update(id) {
            // drawn on since the list was read: the next push joins the two
            if (it.pending.any { o -> !o.onlyLive }) it
            else SyncRules.met(it, s.state, s.state.rev, emptySet()).copy(changedAt = maxOf(at, 0))
        }
        if (known == null) designs.add(Design(s.state.copy(intents = emptyList()), remote?.createdAt?.takeIf { it > 0 } ?: at, at, computer, there = true, baseRev = s.state.rev))
        pictures(id)
    }

    /** The files the design shows and this phone lacks. */
    fun pictures(id: String) {
        val d = designs.design(id) ?: return
        for (path in SyncRules.paths(d.state)) {
            if (LocalSession.isLocalPicture(path) || designs.hasPicture(id, path)) continue
            api.picture(id, path)?.let { designs.putPicture(id, path, it) }
        }
    }

    companion object {
        private const val MAX_TURNS = 8
        fun mime(b: ByteArray) = if (b.size > 2 && b[0] == 0x89.toByte() && b[1] == 'P'.code.toByte()) "image/png" else "image/jpeg"
    }
}
