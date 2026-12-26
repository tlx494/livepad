package com.danielodea.livepad.protocol

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

const val PROTOCOL_VERSION = 1

// ---------- Client to server ----------

sealed interface ClientMessage

@Serializable
data class Hello(
    val role: String,
    val clientId: String,
    val sessionId: String? = null,
    val clientMono: Double,
) : ClientMessage

/** Round 2 (P): sent instead of [Hello]: creates (or adds to) the session [session] and joins it. */
@Serializable
data class SessionImport(
    val role: String,
    val clientId: String,
    val clientMono: Double,
    val session: ImportedSession,
) : ClientMessage

@Serializable data class Ping(val clientMono: Double) : ClientMessage
@Serializable data class StrokeAdd(val stroke: Stroke) : ClientMessage
/** [images]: round 5, placed pictures that go with the lines ("Clear page"), in the same undo step. */
@Serializable data class StrokeErase(val ids: List<String>, val images: List<String>? = null) : ClientMessage
@Serializable data class Undo(val clientId: String) : ClientMessage
@Serializable data class Redo(val clientId: String) : ClientMessage
@Serializable data class PageAdd(val page: Page) : ClientMessage
@Serializable data class PageSelect(val pageId: String) : ClientMessage
@Serializable data class SelectionAdd(val selection: Selection) : ClientMessage
@Serializable data class TranscriptEdit(val segmentId: String, val text: String) : ClientMessage

/** Round 4 (U): a finished line this phone made itself while the computer was away or had no speech-to-text. */
@Serializable data class TranscriptAdd(val segment: Segment) : ClientMessage

/** `optionId == null` clears the underlay; it is sent as an explicit JSON null. */
/** `image` (v1.1) is set by the server in the broadcast op; clients leave it null. */
@Serializable data class OptionPick(val optionId: String?, val opacity: Double? = null, val image: String? = null,
    /** Round 5: the page it is for; null = the current page. */
    val pageId: String? = null,
    /** Round 5: the ink layer this pick opened, set by the server in the broadcast op. */
    val layer: InkLayer? = null,
) : ClientMessage
@Serializable data class OptionRefine(val optionId: String) : ClientMessage
/** "One more": another option in the newest round of the open page. */
@Serializable data object OptionMore : ClientMessage
@Serializable data class Send(val note: String? = null) : ClientMessage
@Serializable data class LiveSet(val on: Boolean) : ClientMessage
@Serializable data class MicState(val on: Boolean, val level: Double? = null) : ClientMessage

/** Typed note; `t` = session time when he started typing. */
@Serializable data class NoteAdd(val id: String, val text: String, val t: Long) : ClientMessage
@Serializable data class BudgetExtend(val aud: Double) : ClientMessage

// v1.1
/** Empty title clears it. */
@Serializable data class PageRename(val pageId: String, val title: String) : ClientMessage
@Serializable data class PageDelete(val pageId: String) : ClientMessage
/** Empty `project` clears it. */
@Serializable data class SessionUpdate(val title: String? = null, val project: String? = null, val autoTitle: Boolean? = null) : ClientMessage
@Serializable data class SelectionRemove(val id: String) : ClientMessage

/** Points added to an unfinished stroke since the last progress for `id`; at most 20 a second, at most 2,000 points. */
@Serializable data class StrokeProgress(
    val id: String,
    val pageId: String,
    val tool: String,
    val color: String,
    val width: Double,
    val points: List<Point>,
) : ClientMessage

/** App came to the front (true) or left it (false). */
@Serializable data class Presence(val active: Boolean) : ClientMessage

// Round 5: sliders. `id` is a slider id or [STEER_CHANGE].
const val STEER_CHANGE = "change"
@Serializable data class SliderValue(val id: String, val value: Int)
/** Exactly one of [change] and [slider], 0..100. */
@Serializable data class SteerSet(val pageId: String, val change: Int? = null, val slider: SliderValue? = null) : ClientMessage
@Serializable data class SteerLock(val pageId: String, val id: String, val locked: Boolean) : ClientMessage
@Serializable data class SteerReset(val pageId: String, val id: String) : ClientMessage
@Serializable data class SteerUse(val pageId: String, val menuId: String, val replace: String? = null) : ClientMessage
@Serializable data class SteerRemove(val pageId: String, val id: String) : ClientMessage
@Serializable data class SteerCustom(val pageId: String, val id: String, val text: String) : ClientMessage

// Round 5: placed pictures
@Serializable data class ImageAdd(val image: PlacedImage) : ClientMessage
@Serializable data class ImageUpdate(
    val id: String,
    val x: Double? = null,
    val y: Double? = null,
    val w: Double? = null,
    val h: Double? = null,
    val rot: Double? = null,
    val z: Int? = null,
) : ClientMessage
@Serializable data class ImageRemove(val id: String) : ClientMessage

// Round 5: ink layers
/** The picked picture's name in [LayerShow.ids], beside layer ids and placed picture ids. */
const val LAYER_PICTURE = "picture"
@Serializable data class LayerShow(val pageId: String, val ids: List<String>, val on: Boolean) : ClientMessage
@Serializable data class LayerMerge(val pageId: String, val id: String) : ClientMessage
@Serializable data class LayerDelete(val pageId: String, val id: String) : ClientMessage
/** Made by the server only: undo of merge and delete. */
@Serializable data class LayerRestore(val layer: InkLayer, val ids: List<String>) : ClientMessage

// Round 5: pages. `content` is set by the server in the broadcast op; without it the reducer waits.
@Serializable data class PageRestore(val pageId: String, val content: PageContent? = null) : ClientMessage
@Serializable data class PageMove(val pageId: String, val index: Int) : ClientMessage
@Serializable data class PageDuplicate(val pageId: String, val newId: String, val content: PageContent? = null) : ClientMessage
/** Round 7: "Good as is" or "Change this"; null takes the answer back. */
@Serializable data class ReviewVerdict(val pageId: String, val verdict: String?, val t: Long) : ClientMessage

const val STROKE_PROGRESS_MAX_POINTS = 2000
const val STROKE_PROGRESS_MAX_RATE = 20

// ---------- Server to client ----------

sealed interface ServerMessage

@Serializable data class StateMsg(
    val state: SessionState,
    /** Round 5: the computer this comes from: a random id it made once, and its host name. */
    val computerId: String? = null,
    val computerName: String? = null,
) : ServerMessage
@Serializable data class ClockMsg(val serverT: Long) : ServerMessage
@Serializable data class PongMsg(val clientMono: Double, val serverT: Long) : ServerMessage

/** An applied client op, broadcast to every client (including the sender). */
data class OpMsg(val op: ClientMessage, val rev: Long?, val by: String?, val t: Long? = null) : ServerMessage

@Serializable data class TranscriptPartial(val segment: Segment) : ServerMessage
@Serializable data class TranscriptFinal(val segment: Segment) : ServerMessage
@Serializable data class RoundStarted(val round: Round) : ServerMessage
@Serializable data class OptionReady(val roundId: String, val option: Option) : ServerMessage
@Serializable data class OptionFailed(val roundId: String, val optionId: String, val reason: String = "") : ServerMessage
@Serializable data class IntentsMsg(val intents: List<Intent>) : ServerMessage
@Serializable data class BudgetMsg(val budget: Budget) : ServerMessage
@Serializable data class NoticeMsg(val level: String, val text: String) : ServerMessage
@Serializable data class RefPushed(val page: Page) : ServerMessage
@Serializable data class GpuMsg(val state: String, val etaMs: Long? = null) : ServerMessage

/** v1.1: another client's ink in progress. Replace with the stroke.add op of the same id; drop after 5 s without an update. */
@Serializable data class StrokeProgressMsg(
    val id: String,
    val pageId: String,
    val tool: String,
    val color: String,
    val width: Double,
    val points: List<Point>,
    val by: String,
) : ServerMessage

/** v1.1: server settings changed. */
@Serializable data class SettingsMsg(val settings: ServerSettings) : ServerMessage
/** Round 5: a page's whole set of sliders, after any change. */
@Serializable data class SteerMsg(val steer: Steer) : ServerMessage
/** Round 5: the open design was deleted; send a [Hello] for [nextId]. */
@Serializable data class SessionClosed(val sessionId: String, val nextId: String) : ServerMessage
/** Round 6: he opened another design on the computer; show it here too. */
@Serializable data class SessionFollow(val sessionId: String) : ServerMessage
/**
 * Round 6: the computer hears the same voice, so this phone's mic goes off. Round 8: or, with [why] "idle", its sound
 * is paid for and nobody said, drew or touched anything for [MIC_IDLE_MS].
 */
@Serializable data class MicOff(val why: String? = null) : ServerMessage
const val MIC_IDLE_MS = 10 * 60_000L
/** Round 8: the new key after Unpair all devices. For pages on the computer itself; a phone never gets it. */
@Serializable data class TokenMsg(val token: String) : ServerMessage
/** Round 7: what changed about a picture's feedback; with [setId] and [n] the page joins that set. */
@Serializable data class ReviewMsg(val pageId: String, val setId: String? = null, val n: Int? = null,
    val saved: ReviewSaved? = null, val pending: Boolean? = null, val ai: ReviewAi? = null) : ServerMessage
/** Round 7: a set of pictures is up; ui/review decides whether to open it now. */
@Serializable data class ReviewOpen(val sessionId: String, val pageId: String, val setId: String, val title: String, val count: Int) : ServerMessage
@Serializable data class ClaudeMsg(val state: String, val text: String? = null, val t: Long) : ServerMessage

/** JSON coding for the wire protocol. Unknown `type` values decode to null (ignored, logged by caller). */
object Protocol {
    val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        encodeDefaults = true
    }

    private val clientTypes: List<Pair<String, KSerializer<out ClientMessage>>> = listOf(
        "hello" to Hello.serializer(),
        "session.import" to SessionImport.serializer(),
        "ping" to Ping.serializer(),
        "stroke.add" to StrokeAdd.serializer(),
        "stroke.erase" to StrokeErase.serializer(),
        "undo" to Undo.serializer(),
        "redo" to Redo.serializer(),
        "page.add" to PageAdd.serializer(),
        "page.select" to PageSelect.serializer(),
        "selection.add" to SelectionAdd.serializer(),
        "transcript.edit" to TranscriptEdit.serializer(),
        "transcript.add" to TranscriptAdd.serializer(),
        "option.pick" to OptionPick.serializer(),
        "option.refine" to OptionRefine.serializer(),
        "option.more" to OptionMore.serializer(),
        "send" to Send.serializer(),
        "live.set" to LiveSet.serializer(),
        "mic.state" to MicState.serializer(),
        "note.add" to NoteAdd.serializer(),
        "budget.extend" to BudgetExtend.serializer(),
        "page.rename" to PageRename.serializer(),
        "page.delete" to PageDelete.serializer(),
        "session.update" to SessionUpdate.serializer(),
        "selection.remove" to SelectionRemove.serializer(),
        "stroke.progress" to StrokeProgress.serializer(),
        "presence" to Presence.serializer(),
        "steer.set" to SteerSet.serializer(),
        "steer.lock" to SteerLock.serializer(),
        "steer.reset" to SteerReset.serializer(),
        "steer.use" to SteerUse.serializer(),
        "steer.remove" to SteerRemove.serializer(),
        "steer.custom" to SteerCustom.serializer(),
        "image.add" to ImageAdd.serializer(),
        "image.update" to ImageUpdate.serializer(),
        "image.remove" to ImageRemove.serializer(),
        "layer.show" to LayerShow.serializer(),
        "layer.merge" to LayerMerge.serializer(),
        "layer.delete" to LayerDelete.serializer(),
        "layer.restore" to LayerRestore.serializer(),
        "page.restore" to PageRestore.serializer(),
        "page.move" to PageMove.serializer(),
        "page.duplicate" to PageDuplicate.serializer(),
        "review.verdict" to ReviewVerdict.serializer(),
    )

    private val serverTypes: Map<String, KSerializer<out ServerMessage>> = mapOf(
        "state" to StateMsg.serializer(),
        "clock" to ClockMsg.serializer(),
        "pong" to PongMsg.serializer(),
        "transcript.partial" to TranscriptPartial.serializer(),
        "transcript.final" to TranscriptFinal.serializer(),
        "round.started" to RoundStarted.serializer(),
        "option.ready" to OptionReady.serializer(),
        "option.failed" to OptionFailed.serializer(),
        "intents" to IntentsMsg.serializer(),
        "budget" to BudgetMsg.serializer(),
        "notice" to NoticeMsg.serializer(),
        "ref.pushed" to RefPushed.serializer(),
        "gpu" to GpuMsg.serializer(),
        "claude" to ClaudeMsg.serializer(),
        "stroke.progress" to StrokeProgressMsg.serializer(),
        "settings" to SettingsMsg.serializer(),
        "steer" to SteerMsg.serializer(),
        "session.closed" to SessionClosed.serializer(),
        "session.follow" to SessionFollow.serializer(),
        "mic.off" to MicOff.serializer(),
        "token" to TokenMsg.serializer(),
        "review" to ReviewMsg.serializer(),
        "review.open" to ReviewOpen.serializer(),
    )

    private val clientByType = clientTypes.toMap()
    private val typeByClass = clientTypes.associate { (type, ser) -> ser.descriptor.serialName to type }

    val knownClientTypes: Set<String> get() = clientByType.keys
    val knownServerTypes: Set<String> get() = serverTypes.keys + "op"

    fun typeOf(msg: ClientMessage): String = typeByClass.getValue(serializerFor(msg).descriptor.serialName)

    @Suppress("UNCHECKED_CAST")
    private fun serializerFor(msg: ClientMessage): KSerializer<ClientMessage> = when (msg) {
        is Hello -> Hello.serializer()
        is SessionImport -> SessionImport.serializer()
        is Ping -> Ping.serializer()
        is StrokeAdd -> StrokeAdd.serializer()
        is StrokeErase -> StrokeErase.serializer()
        is Undo -> Undo.serializer()
        is Redo -> Redo.serializer()
        is PageAdd -> PageAdd.serializer()
        is PageSelect -> PageSelect.serializer()
        is SelectionAdd -> SelectionAdd.serializer()
        is TranscriptEdit -> TranscriptEdit.serializer()
        is TranscriptAdd -> TranscriptAdd.serializer()
        is OptionPick -> OptionPick.serializer()
        is OptionRefine -> OptionRefine.serializer()
        is OptionMore -> OptionMore.serializer()
        is Send -> Send.serializer()
        is LiveSet -> LiveSet.serializer()
        is MicState -> MicState.serializer()
        is NoteAdd -> NoteAdd.serializer()
        is BudgetExtend -> BudgetExtend.serializer()
        is PageRename -> PageRename.serializer()
        is PageDelete -> PageDelete.serializer()
        is SessionUpdate -> SessionUpdate.serializer()
        is SelectionRemove -> SelectionRemove.serializer()
        is StrokeProgress -> StrokeProgress.serializer()
        is Presence -> Presence.serializer()
        is SteerSet -> SteerSet.serializer()
        is SteerLock -> SteerLock.serializer()
        is SteerReset -> SteerReset.serializer()
        is SteerUse -> SteerUse.serializer()
        is SteerRemove -> SteerRemove.serializer()
        is SteerCustom -> SteerCustom.serializer()
        is ImageAdd -> ImageAdd.serializer()
        is ImageUpdate -> ImageUpdate.serializer()
        is ImageRemove -> ImageRemove.serializer()
        is LayerShow -> LayerShow.serializer()
        is LayerMerge -> LayerMerge.serializer()
        is LayerDelete -> LayerDelete.serializer()
        is LayerRestore -> LayerRestore.serializer()
        is PageRestore -> PageRestore.serializer()
        is PageMove -> PageMove.serializer()
        is PageDuplicate -> PageDuplicate.serializer()
        is ReviewVerdict -> ReviewVerdict.serializer()
    } as KSerializer<ClientMessage>

    fun encodeClientObject(msg: ClientMessage): JsonObject {
        val body = json.encodeToJsonElement(serializerFor(msg), msg).jsonObject
        val out = LinkedHashMap<String, JsonElement>()
        out["v"] = JsonPrimitive(PROTOCOL_VERSION)
        out["type"] = JsonPrimitive(typeOf(msg))
        out.putAll(body)
        if (msg is OptionPick && msg.optionId == null) out["optionId"] = JsonNull
        if (msg is ReviewVerdict && msg.verdict == null) out["verdict"] = JsonNull
        return JsonObject(out)
    }

    fun encodeClient(msg: ClientMessage): String = encodeClientObject(msg).toString()

    @Suppress("UNCHECKED_CAST")
    fun encodeServerObject(msg: ServerMessage): JsonObject {
        val out = LinkedHashMap<String, JsonElement>()
        out["v"] = JsonPrimitive(PROTOCOL_VERSION)
        if (msg is OpMsg) {
            out["type"] = JsonPrimitive("op")
            out["op"] = encodeClientObject(msg.op)
            msg.rev?.let { out["rev"] = JsonPrimitive(it) }
            msg.by?.let { out["by"] = JsonPrimitive(it) }
            msg.t?.let { out["t"] = JsonPrimitive(it) }
            return JsonObject(out)
        }
        val (type, ser) = serverTypes.entries.first { it.value.descriptor.serialName == msg::class.qualifiedName }
            .let { it.key to it.value as KSerializer<ServerMessage> }
        out["type"] = JsonPrimitive(type)
        out.putAll(json.encodeToJsonElement(ser, msg).jsonObject)
        return JsonObject(out)
    }

    /** Decodes a client message object (used for `op` payloads and round-trip tests). */
    fun decodeClientObject(obj: JsonObject): ClientMessage? {
        val type = obj["type"]?.jsonPrimitive?.contentOrNull ?: return null
        val ser = clientByType[type] ?: return null
        return json.decodeFromJsonElement(ser, obj)
    }

    fun decodeClient(text: String): ClientMessage? = decodeClientObject(json.parseToJsonElement(text).jsonObject)

    /** Returns null for unknown types. Throws on malformed JSON for known types. */
    fun decodeServer(text: String): ServerMessage? = decodeServerObject(json.parseToJsonElement(text).jsonObject)

    fun decodeServerObject(obj: JsonObject): ServerMessage? {
        val type = obj["type"]?.jsonPrimitive?.contentOrNull ?: return null
        if (type == "op") {
            val opObj = obj["op"]?.jsonObject ?: return null
            val op = decodeClientObject(opObj) ?: return null
            val rev = (obj["rev"] ?: opObj["rev"])?.jsonPrimitive?.longOrNull
            val by = (obj["by"] ?: opObj["by"])?.jsonPrimitive?.contentOrNull
            return OpMsg(op, rev, by, obj["t"]?.jsonPrimitive?.longOrNull)
        }
        val ser = serverTypes[type] ?: return null
        return json.decodeFromJsonElement(ser, obj)
    }

    fun messageType(text: String): String? =
        runCatching { json.parseToJsonElement(text).jsonObject["type"]?.jsonPrimitive?.contentOrNull }.getOrNull()
}
