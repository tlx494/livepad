package com.danielodea.livepad.core

import java.net.URLDecoder
import java.net.URLEncoder

/**
 * What a code or a link says: where the computer is, and what it takes. Since round 8 that is a [code] good once
 * and for ten minutes, which [PairApi][com.danielodea.livepad.net.PairApi] trades for the key; an older computer's code holds the key itself ([token]).
 */
data class PairLink(val host: String, val name: String? = null, val token: String? = null, val code: String? = null, val computer: String? = null) {
    fun with(key: String) = Pairing(host, key, name)

    /** What to call it in a question. */
    val called get() = computer ?: name?.substringBefore(".local") ?: host
}

/** The computer's host (`ip:port`) and its long key. */
data class Pairing(val host: String, val token: String, val name: String? = null) {
    private val enc get() = URLEncoder.encode(token, "UTF-8")

    /** Hosts to try in turn: the IP first, then the `.local` name. */
    fun hosts(): List<String> = listOfNotNull(host, name?.takeIf { it.isNotBlank() && it != host })

    /** The same computer at the address for attempt [attempt]: every call of one attempt goes to one address. */
    fun at(attempt: Int) = hosts().let { copy(host = it[attempt % it.size]) }

    /** WebSocket URL for reconnect attempt [attempt] (cycles through [hosts]). */
    fun wsUrl(attempt: Int = 0) = "ws://${hosts()[attempt % hosts().size]}/ws?token=$enc"
    fun httpBase() = "http://$host"

    /** The computer's mic test: sound in, words back, nothing kept (server/src/net/mic-test.ts). */
    fun micTestUrl() = "ws://$host/ws/mic-test?token=$enc"

    /** Absolute URL for an image path from the protocol (`gens/..`, `/img/<sid>/..` or a full URL). */
    fun imageUrl(sessionId: String, image: String): String {
        val path = when {
            image.startsWith("http://") || image.startsWith("https://") ->
                image.substringAfter("://").substringAfter('/').let { "/" + it.substringBefore('?') }
            image.startsWith("/") -> image.substringBefore('?')
            else -> "/img/$sessionId/$image"
        }
        return "${httpBase()}$path?token=$enc"
    }

    companion object {
        const val DEFAULT_PORT = 7777

        /** `livepad://pair?host=<ip>:7777&name=..&code=..&computer=..`, or a web address with the key. A damaged one is null. */
        fun parse(text: String): PairLink? = runCatching { read(text) }.getOrNull()

        private fun read(text: String): PairLink? {
            val t = text.trim()
            val schemeEnd = t.indexOf("://")
            if (schemeEnd < 0) return null
            val scheme = t.substring(0, schemeEnd).lowercase()
            val rest = t.substring(schemeEnd + 3)
            val params = HashMap<String, String>()
            val query = rest.substringAfter('?', "").substringBefore('#') + "&" + rest.substringAfter('#', "")
            for (kv in query.split('&')) {
                val k = kv.substringBefore('=', "")
                if (k.isEmpty()) continue
                params[k] = URLDecoder.decode(kv.substringAfter('='), "UTF-8")
            }
            val host = when (scheme) {
                "livepad" -> params["host"]
                "http", "https" -> rest.substringBefore('/').substringBefore('?').substringBefore('#')
                else -> null
            }
            val given = { k: String -> params[k]?.takeIf { it.isNotBlank() } }
            if (host.isNullOrBlank() || (given("token") == null && given("code") == null)) return null
            return PairLink(withPort(host), given("name")?.let { withPort(it) }, given("token"), given("code"), given("computer")?.take(60))
        }

        /** What the camera read: only a LivePad link counts. */
        fun scanned(text: String): PairLink? = if (text.trim().startsWith("livepad://", ignoreCase = true)) parse(text) else null

        /** A typed address as `host:port`; null when it cannot be one. */
        fun address(typed: String): String? {
            val host = typed.trim().substringAfter("://").substringBefore('/').trim()
            return host.takeIf { Regex("[A-Za-z0-9.-]+(:\\d{1,5})?").matches(it) }?.let { withPort(it) }
        }

        /** The computer's `.local` name at the same port, so pairing survives a new address. */
        fun localName(computer: String?, host: String): String? =
            computer?.takeIf { Regex("[A-Za-z0-9-]+").matches(it) }?.let { "$it.local:${host.substringAfterLast(':')}" }

        private fun withPort(host: String) = if (host.contains(':')) host else "$host:$DEFAULT_PORT"
    }
}
