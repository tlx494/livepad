package com.danielodea.livepad.net

import com.danielodea.livepad.core.PairLink
import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.protocol.Protocol
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/** Why a phone did not pair. Each has its own line on screen, because each has its own way out. */
enum class PairProblem { NETWORK_DENIED, NO_WIFI, UNREACHABLE, NOT_LIVEPAD, OUTDATED, WRONG_CODE, WAIT, REFUSED }

sealed interface PairResult {
    data class Ok(val pairing: Pairing) : PairResult
    /** [waitS]: for [PairProblem.WAIT], the seconds until the computer takes a code again. */
    data class Failed(val why: PairProblem, val waitS: Int = 0) : PairResult
}

/** The two ways to pair: a scanned code or six digits, each traded for the key. An older computer's code holds the key. */
class PairApi(http: OkHttpClient, timeoutMs: Long = 3000) {
    private val http = http.newBuilder().callTimeout(timeoutMs, TimeUnit.MILLISECONDS).build()

    private class Answer(val code: Int, val body: JsonObject?) {
        fun text(key: String) = (body?.get(key) as? JsonPrimitive)?.contentOrNull
        fun number(key: String) = (body?.get(key) as? JsonPrimitive)?.intOrNull
    }

    /** Null when nothing answered. */
    private fun ask(request: Request.Builder): Answer? = runCatching {
        http.newCall(request.build()).execute().use { r ->
            Answer(r.code, runCatching { Protocol.json.parseToJsonElement(r.body.string()) as? JsonObject }.getOrNull())
        }
    }.getOrNull()

    /** Null = LivePad answers at [host]. Asked first, so neither the key nor the digits go to anything else. */
    private fun notLivePad(host: String): PairProblem? {
        val a = ask(Request.Builder().url("http://$host/healthz")) ?: return PairProblem.UNREACHABLE
        return if (a.code == 200 && a.text("ok") == "true" && a.body?.containsKey("version") == true) null else PairProblem.NOT_LIVEPAD
    }

    /** A scanned code or a link. */
    suspend fun withLink(l: PairLink, deviceName: String): PairResult {
        l.token?.let { return withKey(l.with(it)) }
        // the code is good once, so it goes to one address only: the first where LivePad answers
        var at: String? = null
        val why = first(listOfNotNull(l.host, l.name?.takeIf { it != l.host })) { host -> notLivePad(host).also { if (it == null) at = host } }
        if (why != null) return PairResult.Failed(why)
        return when (val r = withCode(at!!, l.code.orEmpty(), deviceName)) {
            is PairResult.Ok -> PairResult.Ok(l.with(r.pairing.token))
            // digits are "not the code shown now"; a picture of one is "not taken any more, scan again"
            is PairResult.Failed -> if (r.why == PairProblem.WRONG_CODE) PairResult.Failed(PairProblem.REFUSED) else r
        }
    }

    /** A key, at the computer's addresses at once: the first that takes it wins, and a dead one costs no time. */
    suspend fun withKey(p: Pairing): PairResult = first(p.hosts()) { keyAt(it, p.token) }?.let { PairResult.Failed(it) } ?: PairResult.Ok(p)

    /** Null as soon as one of [hosts] is fine by [ask], else the answer that says most. */
    private suspend fun first(hosts: List<String>, ask: (String) -> PairProblem?): PairProblem? {
        val answers = Channel<PairProblem?>(Channel.UNLIMITED)
        // on its own, not under the caller: nothing can interrupt a name lookup, so waiting for it to end would take seconds
        val asking = CoroutineScope(Dispatchers.IO)
        hosts.forEach { host -> asking.launch { answers.send(runCatching { ask(host) }.getOrDefault(PairProblem.UNREACHABLE)) } }
        try {
            val why = buildList { repeat(hosts.size) { add(answers.receive() ?: return null) } }
            return listOf(PairProblem.REFUSED, PairProblem.NOT_LIVEPAD).firstOrNull { it in why } ?: PairProblem.UNREACHABLE
        } finally {
            asking.cancel()
        }
    }

    /** Null = the computer at [host] takes the key. */
    private fun keyAt(host: String, token: String): PairProblem? {
        notLivePad(host)?.let { return it }
        val a = ask(Request.Builder().url("http://$host/api/settings").header("Authorization", "Bearer $token")) ?: return PairProblem.UNREACHABLE
        return if (a.code in 200..299) null else PairProblem.REFUSED
    }

    /** Six digits, or what a picture held, for the computer at [host] (`ip:port`). */
    suspend fun withCode(host: String, code: String, deviceName: String): PairResult = withContext(Dispatchers.IO) {
        val problem = runCatching { notLivePad(host) }.getOrDefault(PairProblem.UNREACHABLE)
        if (problem != null) return@withContext PairResult.Failed(problem)
        val body = buildJsonObject { put("code", code); put("deviceName", deviceName) }.toString().toRequestBody("application/json".toMediaType())
        val a = ask(Request.Builder().url("http://$host/api/pair").post(body)) ?: return@withContext PairResult.Failed(PairProblem.UNREACHABLE)
        val token = a.text("token")
        when {
            a.code == 200 && !token.isNullOrBlank() -> PairResult.Ok(Pairing(host, token, Pairing.localName(a.text("computerName"), host)))
            a.text("error") == "wrong_code" -> PairResult.Failed(PairProblem.WRONG_CODE)
            a.text("error") == "wait" -> PairResult.Failed(PairProblem.WAIT, a.number("waitS") ?: 30)
            else -> PairResult.Failed(PairProblem.OUTDATED)
        }
    }
}
