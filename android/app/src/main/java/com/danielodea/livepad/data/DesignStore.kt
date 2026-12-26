package com.danielodea.livepad.data

import com.danielodea.livepad.core.Design
import com.danielodea.livepad.core.DesignChange
import com.danielodea.livepad.core.DesignMeta
import com.danielodea.livepad.core.Designs
import com.danielodea.livepad.protocol.Protocol
import kotlinx.serialization.KSerializer
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * The designs on this phone, one folder each:
 *
 * ```
 * designs/<id>/design.json     the whole design (core/Design.kt)
 *              changes.jsonl   changes made since design.json was written, one line each
 *              meta.json       what the gallery shows; made again when it does not belong to design.json
 *              files/<path>    pictures, under the path the protocol gives them (or `local/...`)
 *              thumb.jpg
 * ```
 *
 * A file is written beside the old one, pushed to the disk and then renamed over it, so a kill at any moment
 * leaves the old or the new one whole. A design that cannot be read is never written over or deleted.
 * All calls block: never from the main thread.
 */
class DesignStore(val root: File, private val step: (String) -> Unit = {}) {
    sealed interface Loaded {
        data class Ok(val design: Design) : Loaded
        data object Missing : Loaded
        data object Broken : Loaded
    }

    private val json get() = Protocol.json

    fun dir(id: String): File {
        require(Designs.safePath(id) && '/' !in id) { "bad design id" }
        return File(root, id)
    }

    private fun designFile(id: String) = File(dir(id), DESIGN)
    private fun changesFile(id: String) = File(dir(id), CHANGES)
    private fun metaFile(id: String) = File(dir(id), META)
    /** Bytes of every design here, the trash included. */
    fun used(): Long = root.walkTopDown().filter { it.isFile }.sumOf { it.length() }
    fun thumb(id: String) = File(dir(id), THUMB)

    fun ids(): List<String> = root.list()?.filter { !it.startsWith(".") && designFile(it).exists() }.orEmpty()

    @Synchronized fun load(id: String): Loaded {
        val f = designFile(id)
        if (!f.exists()) return Loaded.Missing
        val d = runCatching { json.decodeFromString(Design.serializer(), f.readText()) }.getOrNull() ?: return Loaded.Broken
        return Loaded.Ok(changes(id).fold(d) { a, c -> a.with(c) })
    }

    fun get(id: String): Design? = (load(id) as? Loaded.Ok)?.design

    /** The whole design; the changes it holds are then dropped from `changes.jsonl`. */
    @Synchronized fun save(d: Design) {
        val id = d.id
        val f = designFile(id)
        f.parentFile?.mkdirs()
        write(f, json.encodeToString(Design.serializer(), d).toByteArray())
        step("design")
        saveMeta(d)
        step("meta")
        val left = changes(id).filter { it.seq > d.seq }
        if (left.isEmpty()) changesFile(id).delete()
        else write(changesFile(id), left.joinToString("") { line(it) }.toByteArray())
        step("changes")
    }

    /** One change, at once. */
    @Synchronized fun append(id: String, c: DesignChange) {
        if (!designFile(id).exists()) return
        FileOutputStream(changesFile(id), true).use {
            // a line cut off by a kill must not swallow this one
            it.write(("\n" + line(c)).toByteArray())
            it.fd.sync()
        }
    }

    private fun line(c: DesignChange) = json.encodeToString(DesignChange.serializer(), c) + "\n"

    private fun changes(id: String): List<DesignChange> {
        val f = changesFile(id)
        if (!f.exists()) return emptyList()
        return f.readLines().filter { it.isNotBlank() }
            .mapNotNull { runCatching { json.decodeFromString(DesignChange.serializer(), it) }.getOrNull() }
    }

    private fun stamp(id: String) = designFile(id).let { "${it.length()}:${it.lastModified()}" }

    private fun saveMeta(d: Design): DesignMeta {
        val m = DesignMeta.of(d, stamp(d.id))
        write(metaFile(d.id), json.encodeToString(DesignMeta.serializer(), m).toByteArray())
        return m
    }

    @Synchronized fun meta(id: String): DesignMeta? {
        val m = runCatching { json.decodeFromString(DesignMeta.serializer(), metaFile(id).readText()) }.getOrNull()
        if (m != null && m.stamp == stamp(id) && changesFile(id).length() == 0L) return m
        return get(id)?.let { saveMeta(it) }
    }

    /** Every readable design, in no order. */
    fun metas(): List<DesignMeta> = ids().mapNotNull { meta(it) }

    // ----- pictures -----

    /** Where the picture with this protocol path is kept, there or not; null for a path that leaves the folder. */
    fun file(id: String, path: String): File? = if (Designs.safePath(path)) File(File(dir(id), FILES), path) else null

    @Synchronized fun putFile(id: String, path: String, bytes: ByteArray): Boolean {
        val f = file(id, path) ?: return false
        f.parentFile?.mkdirs()
        write(f, bytes)
        return true
    }

    fun putThumb(id: String, bytes: ByteArray) {
        if (designFile(id).exists()) write(thumb(id), bytes)
    }

    /** Delete for good. */
    @Synchronized fun remove(id: String) {
        // out of the way in one move first: a kill half way must not leave half a design
        val gone = File(root, ".gone-$id")
        gone.deleteRecursively()
        if (dir(id).renameTo(gone)) gone.deleteRecursively()
    }

    /** Folders a kill left half deleted. */
    fun sweep() {
        root.listFiles { f -> f.name.startsWith(".gone-") }?.forEach { it.deleteRecursively() }
    }

    /** One small text file beside the designs (`open`, `known.json`). */
    fun note(name: String): String? = File(root, ".$name").takeIf { it.exists() }?.readText()

    @Synchronized fun putNote(name: String, text: String) {
        root.mkdirs()
        write(File(root, ".$name"), text.toByteArray())
    }

    fun <T> readNote(name: String, s: KSerializer<T>): T? = note(name)?.let { runCatching { json.decodeFromString(s, it) }.getOrNull() }
    fun <T> writeNote(name: String, s: KSerializer<T>, v: T) = putNote(name, json.encodeToString(s, v))

    private fun write(f: File, bytes: ByteArray) {
        val tmp = File(f.path + ".tmp")
        FileOutputStream(tmp).use {
            it.write(bytes)
            step("half ${f.name}")
            it.fd.sync()
        }
        step("written ${f.name}")
        Files.move(tmp.toPath(), f.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }

    private companion object {
        const val DESIGN = "design.json"
        const val CHANGES = "changes.jsonl"
        const val META = "meta.json"
        const val THUMB = "thumb.jpg"
        const val FILES = "files"
    }
}
