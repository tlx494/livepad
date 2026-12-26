package com.danielodea.livepad.net

import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress

/**
 * Cleartext (http:// and ws://) is permitted ONLY to private/local network addresses:
 * loopback, RFC 1918 IPv4, link-local, IPv6 ULA (fc00::/7), `localhost`, and `*.local` mDNS names.
 * Enforced at both request-host level (before DNS) and resolved-IP level (before sending bytes).
 */
object PrivateNetwork {
    private val label = Regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")

    fun isPrivateAddress(addr: InetAddress): Boolean {
        if (addr.isAnyLocalAddress || addr.isMulticastAddress) return false
        if (addr.isLoopbackAddress || addr.isLinkLocalAddress || addr.isSiteLocalAddress) return true
        val b = addr.address
        return when (addr) {
            is Inet4Address -> {
                val b0 = b[0].toInt() and 0xFF
                val b1 = b[1].toInt() and 0xFF
                b0 == 10 || (b0 == 172 && b1 in 16..31) || (b0 == 192 && b1 == 168) ||
                    b0 == 127 || (b0 == 169 && b1 == 254)
            }
            is Inet6Address -> {
                // IPv6 Unique Local Address (fc00::/7)
                (b[0].toInt() and 0xFE) == 0xFC
            }
            else -> false
        }
    }

    /** Checks a URL host string without performing DNS resolution. */
    fun isAllowedCleartextHost(rawHost: String): Boolean {
        val host = rawHost.trim().removePrefix("[").removeSuffix("]").lowercase()
        if (host.isEmpty()) return false
        if (host == "localhost") return true
        if (host.endsWith(".local")) {
            val parts = host.removeSuffix(".local").split('.')
            return parts.isNotEmpty() && parts.all { label.matches(it) }
        }
        val literal = parseIpLiteral(host) ?: return false
        return isPrivateAddress(literal)
    }

    /** Parses an IPv4 or IPv6 literal purely syntactically (never queries DNS). */
    fun parseIpLiteral(host: String): InetAddress? {
        val h = host.trim().removePrefix("[").removeSuffix("]")
        if (h.isEmpty()) return null
        if (':' in h) {
            // IPv6 literal: strip optional zone id (%wlan0)
            val bare = h.substringBefore('%')
            if (!bare.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' || it == ':' || it == '.' }) return null
            return runCatching { InetAddress.getByName(bare) as? Inet6Address }.getOrNull()
        }
        val parts = h.split('.')
        if (parts.size != 4) return null
        val bytes = ByteArray(4)
        for (i in 0..3) {
            val part = parts[i]
            if (part.isEmpty() || part.length > 3 || !part.all(Char::isDigit)) return null
            val v = part.toIntOrNull() ?: return null
            if (v !in 0..255) return null
            bytes[i] = v.toByte()
        }
        return InetAddress.getByAddress(bytes)
    }

    /** Application interceptor: blocks cleartext to public hosts before DNS lookup. */
    fun hostGuard(): Interceptor = Interceptor { chain ->
        val req = chain.request()
        if (!req.isHttps && !isAllowedCleartextHost(req.url.host)) {
            throw IOException("Cleartext traffic is only permitted to private network addresses")
        }
        chain.proceed(req)
    }

    /** Network interceptor: verifies the resolved socket IP on every cleartext hop (blocks DNS rebinding / redirects). */
    fun resolvedIpGuard(): Interceptor = Interceptor { chain ->
        val req = chain.request()
        if (!req.isHttps) {
            if (!isAllowedCleartextHost(req.url.host)) {
                throw IOException("Cleartext traffic is only permitted to private network addresses")
            }
            val addr = chain.connection()?.route()?.socketAddress?.address
            if (addr == null || !isPrivateAddress(addr)) {
                throw IOException("Cleartext traffic resolved to a non-private address")
            }
        }
        chain.proceed(req)
    }
}
