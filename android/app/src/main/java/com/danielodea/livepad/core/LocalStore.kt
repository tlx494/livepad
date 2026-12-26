package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.ClientMessage
import com.danielodea.livepad.protocol.Protocol
import com.danielodea.livepad.protocol.SessionState
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import java.io.File

/**
 * Round 2 (P): what the phone keeps across restarts so drawing never depends on a computer.
 *
 * @property state the session on screen (local, or the last one a computer sent plus ops made since)
 * @property localOnly true while the session exists only on this phone (never imported)
 * @property host the computer [state] came from (`ip:port`), null while local
 * @property importPending a `session.import` was started and not yet confirmed
 * @property outbox ops for the computer not yet confirmed, encoded as on the wire
 * @property pictures pictures still to upload after an import: page id to a file under the app's files
 */
@Serializable
data class LocalSnapshot(
    val state: SessionState,
    val localOnly: Boolean,
    val host: String? = null,
    val importPending: Boolean = false,
    val outbox: List<JsonObject> = emptyList(),
    val pictures: Map<String, String> = emptyMap(),
    val version: Int = 1,
) {
    fun outboxMessages(): List<ClientMessage> = outbox.mapNotNull { runCatching { Protocol.decodeClientObject(it) }.getOrNull() }

    companion object {
        fun encodeOutbox(msgs: List<ClientMessage>): List<JsonObject> = msgs.map { Protocol.encodeClientObject(it) }
    }
}

/** One JSON file, written whole to a temp file and renamed, so a kill mid-write leaves the last good copy. */
class LocalStore(private val file: File) {
    @Synchronized fun save(s: LocalSnapshot) {
        file.parentFile?.mkdirs()
        val tmp = File(file.path + ".tmp")
        tmp.writeText(Protocol.json.encodeToString(LocalSnapshot.serializer(), s))
        if (!tmp.renameTo(file)) {
            file.delete()
            tmp.renameTo(file)
        }
    }

    /** Null when there is nothing saved or the file cannot be read (then the app starts a fresh page). */
    @Synchronized fun load(): LocalSnapshot? {
        if (!file.exists()) return null
        return runCatching { Protocol.json.decodeFromString(LocalSnapshot.serializer(), file.readText()) }.getOrNull()
    }

    @Synchronized fun clear() { file.delete() }
}
