package com.danielodea.livepad.net

import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.protocol.Protocol
import com.danielodea.livepad.protocol.Round
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.URLEncoder

/** The HTTP side of the protocol (gallery, history, export, uploads, settings): request and reply, token as bearer. */
class Api(private val http: OkHttpClient, private val pairing: () -> Pairing?) {

    /** What the phone does itself: page thumbnails always, exports when the computer is not there. */
    interface LocalBackend {
        suspend fun exportPng(sessionId: String, pageId: String, layers: String, long: Int): ByteArray?
        fun pageThumbUrl(sessionId: String, pageId: String): String?
    }

    @Volatile var local: LocalBackend? = null

    /** A call's outcome: the value, a 409 (session open on another device), or a failure. */
    sealed interface Result<out T> {
        data class Ok<T>(val value: T) : Result<T>
        data object Conflict : Result<Nothing>
        data class Failed(val code: Int?, val message: String?) : Result<Nothing>
    }

    @Serializable private data class RoundsReply(val rounds: List<Round> = emptyList())

    private val json get() = Protocol.json
    private val jsonType = "application/json".toMediaType()

    private fun base(): Pairing = pairing() ?: throw IOException("not paired")

    private fun req(path: String) = Request.Builder().url("${base().httpBase()}$path")
        .header("Authorization", "Bearer ${base().token}")

    /** [request] is built in here too: with no computer paired it throws, and that is a failed call, not a crash. */
    private suspend fun <T> call(request: () -> Request, parse: (String) -> T): Result<T> = withContext(Dispatchers.IO) {
        try {
            http.newCall(request()).execute().use { res ->
                when {
                    res.code == 409 -> Result.Conflict
                    !res.isSuccessful -> Result.Failed(res.code, res.message)
                    else -> Result.Ok(parse(res.body.string()))
                }
            }
        } catch (e: Exception) {
            Result.Failed(null, e.message)
        }
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    suspend fun rounds(sessionId: String, pageId: String, limit: Int = 50, before: Long? = null): Result<List<Round>> {
        val q = "pageId=${enc(pageId)}&limit=$limit" + (before?.let { "&before=$it" } ?: "")
        return call({ req("/api/sessions/${enc(sessionId)}/rounds?$q").get().build() }) { json.decodeFromString<RoundsReply>(it).rounds }
    }

    /** The page as PNG: layers all | ink | image, at most [long] px on the long side. */
    suspend fun exportPng(sessionId: String, pageId: String, layers: String, long: Int = 2048): Result<ByteArray> {
        val remote: Result<ByteArray> = if (pairing() == null) Result.Failed(null, "not paired") else withContext(Dispatchers.IO) {
            try {
                http.newCall(req("/api/sessions/${enc(sessionId)}/pages/${enc(pageId)}/export.png?layers=$layers&long=$long").get().build())
                    .execute().use { res ->
                        if (!res.isSuccessful) Result.Failed(res.code, res.message) else Result.Ok(res.body.bytes())
                    }
            } catch (e: Exception) {
                Result.Failed(null, e.message)
            }
        }
        if (remote is Result.Ok) return remote
        // round 2 (P): no computer, or it is not answering: the phone draws the page itself
        return local?.exportPng(sessionId, pageId, layers, long)?.let { Result.Ok(it) } ?: remote
    }

    /** Image source of a page's small picture, drawn on the phone: it is right with and without a computer. */
    fun pageThumbUrl(sessionId: String, pageId: String): String? = local?.pageThumbUrl(sessionId, pageId)

    /**
     * Round 7: tells the computer what this phone did with a set of pictures. Works before the app has connected
     * (a push woke it), so it is given the pairing, and tries both of its addresses.
     */
    suspend fun reviewAnswer(pairing: Pairing, setId: String, how: String): Boolean = withContext(Dispatchers.IO) {
        val body = buildJsonObject { put("how", how) }.toString()
        val quick = http.newBuilder().callTimeout(4, java.util.concurrent.TimeUnit.SECONDS).build()
        listOf(pairing.at(0), pairing.at(1)).distinct().any { p ->
            runCatching {
                quick.newCall(Request.Builder().url("${p.httpBase()}/api/reviews/${enc(setId)}/phone").header("Authorization", "Bearer ${p.token}")
                    .post(body.toRequestBody(jsonType)).build()).execute().use { it.isSuccessful }
            }.getOrDefault(false)
        }
    }

    /** The server's version from `/healthz`, when it reports one. */
    suspend fun serverVersion(): Result<String> = call({ req("/healthz").get().build() }) { body ->
        (json.decodeFromString<JsonObject>(body)["version"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: "?"
    }

    suspend fun settings(): Result<JsonObject> = call({ req("/api/settings").get().build() }) { json.decodeFromString<JsonObject>(it) }

    suspend fun putSettings(partial: JsonObject): Result<JsonObject> =
        call({ req("/api/settings").put(partial.toString().toRequestBody(jsonType)).build() }) { json.decodeFromString<JsonObject>(it) }
}
