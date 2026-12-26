package com.danielodea.livepad.net

import com.danielodea.livepad.core.DesignMeta
import com.danielodea.livepad.diag.LpLog
import com.danielodea.livepad.core.Home
import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.core.SyncRules
import com.danielodea.livepad.data.DesignLibrary
import com.danielodea.livepad.protocol.SyncList
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/** What the phone remembers about the computers it was paired with. */
@Serializable data class Known(val homes: List<Home> = emptyList(), val kept: List<String> = emptyList()) {
    fun has(h: Home) = homes.any { it.same(h) }
}

/** Where designs with no home go when a computer is met ([SyncRules] has the rest). */
object Adoption {
    enum class Move { NOTHING, GO, ASK }

    /** The first computer ever gets them by itself; any other, and this one again, only when he says so. */
    fun move(loose: Int, known: Known, computer: Home): Move = when {
        loose == 0 -> Move.NOTHING
        known.homes.isEmpty() -> Move.GO
        else -> Move.ASK
    }

    /** Designs of this phone worth asking about: not blank, not in the Trash, and not kept here before. */
    fun loose(all: List<DesignMeta>, known: Known) = all.filter { it.home == null && it.deletedAt == null && !it.empty && it.id !in known.kept }
}

/**
 * Runs the sync: before the open design joins its computer, and for all the others afterwards. One design at a
 * time holds [gate], so opening a design never waits for the rest.
 */
class Syncer(private val scope: CoroutineScope, http: OkHttpClient, private val library: DesignLibrary, private val log: (String) -> Unit) {
    /** Asked once when another computer is met. */
    data class Question(val computer: Home, val ids: List<String>)
    /** [count] designs are on their way to [computer], the first one this phone has met. */
    data class Moving(val computer: Home, val count: Int)

    private val http = http.newBuilder().connectTimeout(4, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).writeTimeout(60, TimeUnit.SECONDS).build()
    private val gate = ReentrantLock(true)
    private var rest: Job? = null

    private val _question = MutableStateFlow<Question?>(null)
    val question: StateFlow<Question?> = _question
    private val _moving = MutableSharedFlow<Moving>(extraBufferCapacity = 4)
    val moving: SharedFlow<Moving> = _moving

    /** The computer it is paired with, once met; before that only its key. */
    private val _computer = MutableStateFlow<Home?>(null)
    val computer: StateFlow<Home?> = _computer

    /** Designs are going over or coming in. */
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy

    var clientId: String = ""
    @Volatile private var at: Pairing? = null

    fun known(): Known = library.store.readNote(KNOWN, Known.serializer()) ?: Known()
    private fun know(f: (Known) -> Known) = library.store.writeNote(KNOWN, Known.serializer(), f(known()))

    fun pairedWith(p: Pairing?) {
        at = p
        _question.value = null
        _computer.value = p?.let { x -> val key = keyOf(x); known().homes.firstOrNull { it.key == key } ?: Home(key = key) }
    }

    private fun engine(p: Pairing, c: Home) = SyncEngine(SyncApi(http, p), library, clientId, c, log)

    /**
     * Meets the computer and brings the open design level with it. Blocks. Returns the design to join, or null
     * when the open one lives elsewhere. [openBlank]: opens a design of the computer in place of a blank page.
     */
    fun meet(p: Pairing, openId: () -> String?, openBlank: (String) -> Unit): Pair<String?, SyncList> {
        at = p
        val list = SyncApi(http, p).list()
        val c = Home(list.computerId, keyOf(p), list.computerName)
        val first = !known().has(c)
        library.metas().filter { it.home != null && it.home != c && (it.home.same(c) || (it.home.computerId == null && list.sessions.any { s -> s.id == it.id })) }
            .forEach { m -> library.update(m.id) { it.copy(home = c) } }
        _computer.value = c
        // at every meeting: a design made while unpaired belongs to nobody yet, also when the computer is an old one
        adopt(c)
        know { k -> k.copy(homes = k.homes.filter { !it.same(c) } + c) }
        val e = engine(p, c)
        var id = openId() ?: return null to list
        val open = library.metas().firstOrNull { it.id == id }
        val newest = list.sessions.maxByOrNull { it.changedAt }
        if (first && open != null && open.empty && !open.there && newest != null) {
            // nothing drawn yet: what is on the computer is more use than one more blank page
            gate.withLock { e.one(newest.id, list); if (library.design(newest.id) == null) e.all(list.copy(sessions = listOf(newest), deleted = emptyList()), skip = { it != newest.id }) }
            if (library.design(newest.id) != null) {
                openBlank(newest.id)
                library.forget(id)
                return newest.id to list
            }
        }
        if (library.design(id)?.home == null && open?.empty == true && _question.value == null) library.update(id) { SyncRules.settleAt(it, c) }
        if (library.design(id)?.home?.same(c) != true) return null to list
        gate.withLock { e.one(id, list) }
        id = openId() ?: return null to list
        return id.takeIf { library.design(it)?.let { d -> d.there && d.deletedAt == null && d.home?.same(c) == true } == true } to list
    }

    private fun adopt(c: Home) {
        val k = known()
        val loose = Adoption.loose(library.metas(), k)
        when (Adoption.move(loose.size, k, c)) {
            Adoption.Move.NOTHING -> Unit
            Adoption.Move.GO -> { take(loose.map { it.id }, c); _moving.tryEmit(Moving(c, loose.size)) }
            Adoption.Move.ASK -> _question.value = Question(c, loose.map { it.id })
        }
    }

    private fun take(ids: List<String>, c: Home) = ids.forEach { id -> library.update(id) { if (it.home == null) SyncRules.settleAt(it, c) else it } }

    /** "Copy" or "Keep here". Blocks. */
    fun answer(copy: Boolean) {
        val q = _question.value ?: return
        _question.value = null
        if (copy) { take(q.ids, q.computer); _moving.tryEmit(Moving(q.computer, q.ids.size)) }
        else know { it.copy(kept = (it.kept + q.ids).distinct()) }
    }

    /** All designs but the one the live link looks after. Asked again while it runs, it runs once more. */
    fun others(list: SyncList? = null, joined: () -> String?) {
        val p = at ?: return
        val before = rest
        rest = scope.launch(Dispatchers.IO) {
            before?.join()
            val c = _computer.value?.takeIf { it.computerId != null } ?: return@launch
            if (at != p) return@launch
            _busy.value = true
            try {
                engine(p, c).all(list ?: SyncApi(http, p).list(), { f -> gate.withLock { f() } }) { it == joined() }
            } catch (e: Exception) {
                LpLog.i(TAG, "sync: ${e.javaClass.simpleName}")
                log("sync stopped: ${e.javaClass.simpleName}")
            } finally { _busy.value = false }
        }
    }

    /** Pictures of the joined design that must be at the computer before its ops can go, and those it lacks. Blocks. */
    fun picturesOf(id: String) {
        val p = at ?: return
        val c = _computer.value?.takeIf { it.computerId != null } ?: return
        gate.withLock {
            val e = engine(p, c)
            library.design(id)?.let { SyncRules.toUpload(it) }.orEmpty().forEach { e.upload(id, it) }
            e.pictures(id)
        }
    }

    companion object {
        private const val TAG = "LivePadSync"
        private const val KNOWN = "known.json"

        fun keyOf(p: Pairing): String =
            java.security.MessageDigest.getInstance("SHA-256").digest(p.token.toByteArray()).take(8).joinToString("") { "%02x".format(it) }
    }
}
