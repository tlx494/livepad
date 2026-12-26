package com.danielodea.livepad.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** Round 5: bodies of the sync routes (docs/protocol.md, "Sync"). Mirror of shared/src/protocol.ts. */

@Serializable data class DeletedSession(val id: String, val t: Long)

/** GET /api/sync/sessions */
@Serializable
data class SyncList(
    val computerId: String,
    val computerName: String? = null,
    val sessions: List<SessionSummary>,
    val deleted: List<DeletedSession>,
)

@Serializable data class SyncFile(val path: String, val bytes: Long)

/** GET /api/sync/sessions/<id> */
@Serializable data class SyncSession(val state: SessionState, val files: List<SyncFile>)

/** One change made while apart: [id] is made on the phone and never used twice, [t] is session time. */
@Serializable
data class SyncOp(val id: String, val t: Long, val op: JsonObject) {
    constructor(id: String, t: Long, msg: ClientMessage) : this(id, t, Protocol.encodeClientObject(msg))
    fun message(): ClientMessage? = Protocol.decodeClientObject(op)
}

/** POST /api/sync/sessions/<id>. [computerId] is the design's home: another computer answers 409 and changes nothing. */
@Serializable
data class SyncPush(
    val clientId: String,
    val computerId: String,
    /** SessionState.rev last had from this computer, 0 for none */
    val baseRev: Long,
    val create: ImportedSession? = null,
    val ops: List<SyncOp>,
)

@Serializable data class SyncPushResult(val rev: Long, val state: SessionState)
