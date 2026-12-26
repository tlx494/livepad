package com.danielodea.livepad.data

import com.danielodea.livepad.core.Design
import com.danielodea.livepad.core.DesignChange
import com.danielodea.livepad.core.DesignMeta
import com.danielodea.livepad.core.Designs
import com.danielodea.livepad.core.Home
import com.danielodea.livepad.core.LocalSession
import com.danielodea.livepad.core.SessionReducer
import com.danielodea.livepad.core.SyncRules
import com.danielodea.livepad.net.DesignAccess
import com.danielodea.livepad.net.Forgotten
import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.SessionUpdate
import com.danielodea.livepad.protocol.SyncOp
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.builtins.ListSerializer
import java.util.concurrent.Executors
import java.util.concurrent.Future

/**
 * Every design on this phone. The open one is held in memory by the SessionController ([open]); this keeps the
 * files and the gallery's list right for both. Calls that read or write files block; [append] and [saveSoon] do not.
 */
class DesignLibrary(val store: DesignStore, private val title: (Long) -> String) : DesignAccess {
    /** The design on screen, changed only through its owner. */
    interface Open {
        val id: String?
        fun read(): Design?
        /** Change it and hand the result to [saveSoon] before letting anyone else change it. */
        fun change(f: (Design) -> Design): Future<*>?
    }

    @Volatile var open: Open? = null

    /** Null until the folder has been read. */
    private val _items = MutableStateFlow<List<DesignMeta>?>(null)
    val items: StateFlow<List<DesignMeta>?> = _items

    /** Goes up when a design's small picture was drawn again. */
    private val _thumbs = MutableStateFlow<Map<String, Long>>(emptyMap())
    val thumbs: StateFlow<Map<String, Long>> = _thumbs

    /** One writer, so that files are written in the order things happened. */
    private val writer = Executors.newSingleThreadExecutor { Thread(it, "livepad-designs").apply { isDaemon = true } }

    fun load() {
        store.sweep()
        val now = System.currentTimeMillis()
        val all = store.metas()
        all.filter { it.deletedAt != null && now - it.deletedAt > Designs.TRASH_MS }.forEach { store.remove(it.id) }
        _items.value = all.filter { it.deletedAt == null || now - it.deletedAt <= Designs.TRASH_MS }
    }

    private fun listed(d: Design) {
        val m = DesignMeta.of(d)
        _items.update { l -> l.orEmpty().filter { it.id != d.id } + m }
    }

    // ----- the open design's writes -----

    fun append(id: String, c: DesignChange) { writer.execute { runCatching { store.append(id, c) } } }

    fun saveSoon(d: Design): Future<*> = writer.submit {
        store.save(d)
        listed(d)
    }

    // ----- DesignAccess -----

    override fun metas(): List<DesignMeta> {
        val o = open?.read() ?: return _items.value.orEmpty()
        return _items.value.orEmpty().filter { it.id != o.id } + DesignMeta.of(o)
    }

    override fun design(id: String): Design? = open?.takeIf { it.id == id }?.read() ?: store.get(id)

    override fun update(id: String, f: (Design) -> Design): Design? {
        synchronized(this) {
            val o = open
            if (o?.id == id) {
                o.change(f)?.get()
                return o.read()
            }
            val was = store.get(id) ?: return null
            val d = f(was)
            if (d != was) writer.submit { store.save(d); listed(d) }.get()
            return d
        }
    }

    /** Opening and closing must not fall between an [update]'s read and its write. */
    fun <T> still(f: () -> T): T = synchronized(this) { f() }

    override fun add(d: Design) {
        val named = if (d.state.title.isBlank()) d.copy(state = d.state.copy(title = title(d.createdAt))) else d
        writer.submit { store.save(named); listed(named) }.get()
    }

    override fun readPicture(id: String, path: String): ByteArray? = store.file(id, path)?.takeIf { it.exists() }?.readBytes()
    override fun hasPicture(id: String, path: String): Boolean = store.file(id, path)?.exists() == true
    override fun putPicture(id: String, path: String, bytes: ByteArray) { store.putFile(id, path, bytes) }

    override fun forgotten(): List<Forgotten> = store.readNote(GONE, ListSerializer(Forgotten.serializer())).orEmpty()
    override fun forgottenTold(id: String) = noteGone { l -> l.filter { it.id != id } }
    @Synchronized private fun noteGone(f: (List<Forgotten>) -> List<Forgotten>) = store.writeNote(GONE, ListSerializer(Forgotten.serializer()), f(forgotten()))

    // ----- what he does in the gallery -----

    /** One op on a design, open or not, kept for its home. */
    fun change(id: String, msg: ClientMessage) {
        val t = System.currentTimeMillis()
        update(id) { d ->
            d.copy(
                state = SessionReducer.applyOp(d.state, msg), changedAt = maxOf(d.changedAt, t),
                pending = if (d.home != null) d.pending + SyncOp(Designs.newId("op"), t, msg) else d.pending,
            )
        }
    }

    fun rename(id: String, title: String) { if (title.isNotBlank()) change(id, SessionUpdate(title = title.trim())) }
    /** An empty name takes it out of its project. */
    fun move(id: String, project: String) = change(id, SessionUpdate(project = project.trim()))

    /** To the Trash; nothing is lost and [restore] brings it back as it was. */
    fun trash(id: String) { update(id) { if (it.deletedAt != null) it else it.copy(deletedAt = System.currentTimeMillis()) } }
    fun restore(id: String) { update(id) { it.copy(deletedAt = null) } }

    /** Gone for good, here and at its home. */
    fun forget(id: String) {
        val d = store.get(id)
        d?.home?.let { h -> if (d.there) noteGone { l -> l.filter { it.id != id } + Forgotten(id, h, d.deletedAt ?: System.currentTimeMillis(), d.baseRev, d.deleteTold) } }
        writer.submit { store.remove(id) }.get()
        _items.update { l -> l?.filter { it.id != id } }
    }

    /** A copy of its own, in the same place, named after the original. Returns its id. */
    fun duplicate(id: String, name: (String) -> String, home: Home?): String? {
        val d = design(id) ?: return null
        val made = HashMap<String, ByteArray>()
        val copy = SyncRules.copyOf(d, name(d.state.title), System.currentTimeMillis()) { path ->
            val bytes = readPicture(id, path) ?: return@copyOf null
            val ext = path.substringAfterLast('.', "jpg")
            (LocalSession.PICTURE_PREFIX + Designs.newId("pic") + "." + ext).also { made[it] = bytes }
        }
        for ((path, bytes) in made) store.putFile(copy.id, path, bytes)
        add(if (home != null) SyncRules.settleAt(copy, home) else copy)
        return copy.id
    }

    // ----- small pictures -----

    /** Drawn after the design last changed. */
    fun thumbIsFresh(id: String): Boolean = store.thumb(id).let { it.exists() && it.lastModified() >= java.io.File(store.dir(id), "design.json").lastModified() }

    fun putThumb(id: String, jpeg: ByteArray) {
        runCatching { store.putThumb(id, jpeg) }
        _thumbs.update { it + (id to (it[id] ?: 0L) + 1) }
    }

    private companion object { const val GONE = "gone.json" }
}
