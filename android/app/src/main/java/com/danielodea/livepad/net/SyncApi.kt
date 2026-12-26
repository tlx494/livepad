package com.danielodea.livepad.net

import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.protocol.DeletedSession
import com.danielodea.livepad.protocol.Page
import com.danielodea.livepad.protocol.Protocol
import com.danielodea.livepad.protocol.SyncList
import com.danielodea.livepad.protocol.SyncPush
import com.danielodea.livepad.protocol.SyncPushResult
import com.danielodea.livepad.protocol.SyncSession
import kotlinx.serialization.Serializable
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.URLEncoder

/** The computer answered, and not with what was asked for. */
class HttpError(val code: Int, message: String) : IOException("$code $message")

/**
 * The sync routes (docs/protocol.md, "Sync"). Blocking; an [IOException] means the computer is not there or
 * went away, and the same call can be made again later.
 */
class SyncApi(private val http: OkHttpClient, private val pairing: Pairing) {
    sealed interface Push {
        data class Ok(val result: SyncPushResult) : Push
        /** Deleted there after everything in the push: it is in their Trash, with the changes. */
        data class Gone(val t: Long) : Push
        data object OtherComputer : Push
        data object Missing : Push
    }

    enum class Delete { DONE, CHANGED, OTHER_COMPUTER }

    @Serializable data class Placed(val image: String, val width: Int, val height: Int)
    @Serializable private data class RefReply(val page: Page)

    private val json get() = Protocol.json

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
    private fun req(path: String) = Request.Builder().url("${pairing.httpBase()}$path").header("Authorization", "Bearer ${pairing.token}")

    private fun <T> call(r: Request, read: (Int, ByteArray) -> T): T = http.newCall(r).execute().use { res -> read(res.code, res.body.bytes()) }

    private fun bad(code: Int, body: ByteArray): Nothing = throw HttpError(code, String(body).take(200))

    fun list(): SyncList = call(req("/api/sync/sessions").get().build()) { code, b ->
        if (code == 200) json.decodeFromString(String(b)) else bad(code, b)
    }

    /** Null when it is not there any more. */
    fun get(id: String): SyncSession? = call(req("/api/sync/sessions/${enc(id)}").get().build()) { code, b ->
        when (code) { 200 -> json.decodeFromString<SyncSession>(String(b)); 404 -> null; else -> bad(code, b) }
    }

    fun push(id: String, p: SyncPush): Push {
        val body = json.encodeToString(SyncPush.serializer(), p).toRequestBody(JSON)
        return call(req("/api/sync/sessions/${enc(id)}").post(body).build()) { code, b ->
            when (code) {
                200 -> Push.Ok(json.decodeFromString(String(b)))
                404 -> Push.Missing
                409 -> Push.OtherComputer
                410 -> Push.Gone(json.decodeFromString<DeletedSession>(String(b)).t)
                else -> bad(code, b)
            }
        }
    }

    /** The path the computer keeps the picture under; the same picture twice gets the same path. */
    fun upload(id: String, bytes: ByteArray, mime: String): String =
        call(req("/api/sessions/${enc(id)}/images").post(bytes.toRequestBody(mime.toMediaType())).build()) { code, b ->
            if (code == 200) json.decodeFromString<Placed>(String(b)).image else bad(code, b)
        }

    fun putRef(id: String, pageId: String, bytes: ByteArray, mime: String): Page =
        call(req("/api/sessions/${enc(id)}/pages/${enc(pageId)}/ref").put(bytes.toRequestBody(mime.toMediaType())).build()) { code, b ->
            if (code == 200) json.decodeFromString<RefReply>(String(b)).page else bad(code, b)
        }

    /** A picture of a design; null when the computer has no such file. */
    fun picture(id: String, path: String): ByteArray? = call(req("/img/${enc(id)}/$path").get().build()) { code, b ->
        when (code) { 200 -> b; 404 -> null; else -> bad(code, b) }
    }

    fun delete(id: String, baseRev: Long, computerId: String): Delete =
        call(req("/api/sessions/${enc(id)}?baseRev=$baseRev&computerId=${enc(computerId)}").delete().build()) { code, b ->
            when (code) { 200, 404 -> Delete.DONE; 412 -> Delete.CHANGED; 409 -> Delete.OTHER_COMPUTER; else -> bad(code, b) }
        }

    /** Out of their Trash. False when it is not in there. */
    fun restore(id: String): Boolean = call(req("/api/sessions/${enc(id)}/restore").post(ByteArray(0).toRequestBody()).build()) { code, b ->
        when (code) { 200 -> true; 404 -> false; else -> bad(code, b) }
    }

    fun forget(id: String) = call(req("/api/trash/${enc(id)}").delete().build()) { code, b -> if (code != 200 && code != 404) bad(code, b) }

    private companion object { val JSON = "application/json".toMediaType() }
}
