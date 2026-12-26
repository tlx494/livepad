package com.danielodea.livepad.data

import com.danielodea.livepad.core.Design
import com.danielodea.livepad.core.Designs
import com.danielodea.livepad.core.Home
import com.danielodea.livepad.core.LocalSession
import com.danielodea.livepad.core.LocalSnapshot
import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.Protocol
import com.danielodea.livepad.protocol.Redo
import com.danielodea.livepad.protocol.SessionState
import com.danielodea.livepad.protocol.StrokeAdd
import com.danielodea.livepad.protocol.StrokeErase
import com.danielodea.livepad.protocol.SyncOp
import com.danielodea.livepad.protocol.Undo
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * The one drawing of the app before it kept designs (`local/session.json`) becomes the first design.
 * The old file is put aside only once the design has been written and read back the same, and it is never
 * deleted. Cut off anywhere, the next start does the rest.
 */
class CarryOver(private val filesDir: File, private val store: DesignStore, private val step: (String) -> Unit = {}) {
    sealed interface Result {
        data class Carried(val id: String) : Result
        data object Nothing : Result

        /** There is an old drawing and it cannot be read. It is left where it is. */
        data object Unreadable : Result
    }

    fun run(title: (Long) -> String): Result {
        val main = File(filesDir, OLD)
        val half = File(filesDir, "$OLD.tmp")
        if (!main.exists() && !half.exists()) return Result.Nothing
        // the old app could be killed between writing the second file and renaming it over the first: then it is the newer one
        val (from, snap) = listOf(main, half).sortedByDescending { it.lastModified() }.firstNotNullOfOrNull { f -> read(f)?.let { f to it } } ?: return Result.Unreadable
        val id = snap.state.id.ifBlank { Designs.newId("ses") }
        if (store.load(id) is DesignStore.Loaded.Missing) {
            for (path in pictures(snap)) {
                val f = File(filesDir, path)
                if (f.exists()) store.putFile(id, path, f.readBytes())
                step("picture")
            }
            val d = design(snap.copy(state = snap.state.copy(id = id)), from.lastModified(), title)
            store.save(d)
            check(store.get(id) == d) { "the carried design does not read back the same" }
            step("saved")
        } else if (store.get(id) == null) return Result.Unreadable
        val other = if (from == main) half else main
        if (other.exists()) aside(other, "$KEPT.other")
        step("half moved")
        aside(from, KEPT)
        step("moved")
        return Result.Carried(id)
    }

    private fun aside(f: File, to: String) {
        Files.move(f.toPath(), File(filesDir, to).toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }

    private fun read(f: File): LocalSnapshot? =
        if (!f.exists()) null else runCatching { Protocol.json.decodeFromString(LocalSnapshot.serializer(), f.readText()) }.getOrNull()

    private fun pictures(s: LocalSnapshot): Set<String> =
        (s.pictures.values + s.state.pages.mapNotNull { it.refImage } + s.state.images.orEmpty().map { it.image })
            .filter { LocalSession.isLocalPicture(it) && Designs.safePath(it) }.toSet()

    companion object {
        const val OLD = "local/session.json"
        const val KEPT = "local/session.carried.json"

        fun design(s: LocalSnapshot, at: Long, title: (Long) -> String): Design {
            val began = s.state.strokes.minOfOrNull { it.points.firstOrNull()?.t ?: at }?.takeIf { it in 1..at } ?: at
            val st = s.state.copy(
                title = s.state.title.ifBlank { title(began) },
                // pictures that were on their way to the computer still are
                pages = s.state.pages.map { p -> s.pictures[p.id]?.let { p.copy(refImage = it) } ?: p },
            )
            // never at a computer: it belongs to this phone, and pairing decides again where it goes
            if (s.localOnly) return Design(st, began, at)
            return Design(st, began, at, Home(key = s.host), there = true, baseRev = s.state.rev, pending = settle(s.outboxMessages(), st, at))
        }

        /**
         * The old queue held `undo` and `redo`, which a computer takes only live. They are turned into what they
         * came to: what he sees now is what the computer should have.
         */
        fun settle(queue: List<ClientMessage>, now: SessionState, at: Long): List<SyncOp> {
            val ink = now.strokes.mapTo(HashSet()) { it.id }
            val erased = queue.filterIsInstance<StrokeErase>().flatMapTo(HashSet()) { it.ids }
            val out = ArrayList<ClientMessage>()
            val undone = ArrayList<String>()
            for (m in queue) when {
                m is Undo || m is Redo -> Unit
                m is StrokeAdd && m.stroke.id !in ink && m.stroke.id !in erased -> undone += m.stroke.id
                m is StrokeErase -> m.copy(ids = m.ids.filter { it !in ink }).let { if (it.ids.isNotEmpty() || !it.images.isNullOrEmpty()) out += it }
                else -> out += m
            }
            // in case the line had gone out before it was undone
            if (undone.isNotEmpty()) out += StrokeErase(undone)
            return out.map { SyncOp(Designs.newId("op"), (it as? StrokeAdd)?.stroke?.points?.lastOrNull()?.t ?: at, it) }
        }
    }
}
