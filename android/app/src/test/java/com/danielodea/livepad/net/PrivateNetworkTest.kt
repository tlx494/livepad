package com.danielodea.livepad.net

import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread

class PrivateNetworkTest {
    @Test fun acceptsPrivateAndLoopbackAddresses() {
        val allowed = listOf(
            "10.0.0.1", "10.0.2.2", "10.255.255.254",
            "172.16.0.1", "172.24.5.6", "172.31.255.254",
            "192.168.0.1", "192.168.1.20", "192.168.255.254",
            "127.0.0.1", "127.0.1.1",
            "169.254.1.10",
            "::1", "fe80::1", "fc00::1", "fd12:3456:789a::1",
        )
        for (ip in allowed) {
            val addr = PrivateNetwork.parseIpLiteral(ip)
            assertTrue("expected $ip to parse as IP literal", addr != null)
            assertTrue("expected $ip to be private", PrivateNetwork.isPrivateAddress(addr!!))
            assertTrue("expected $ip to be allowed cleartext host", PrivateNetwork.isAllowedCleartextHost(ip))
        }
    }

    @Test fun rejectsPublicAndUnspecifiedAddresses() {
        val rejected = listOf(
            "8.8.8.8", "1.1.1.1", "93.184.216.34",
            "172.15.255.255", "172.32.0.1",
            "192.167.1.1", "192.169.0.1",
            "100.64.0.1", "0.0.0.0", "224.0.0.1",
            "2606:4700:4700::1111", "::",
        )
        for (ip in rejected) {
            val addr = PrivateNetwork.parseIpLiteral(ip)
            assertTrue("expected $ip to parse as IP literal", addr != null)
            assertFalse("expected $ip to be rejected", PrivateNetwork.isPrivateAddress(addr!!))
            assertFalse("expected $ip to be blocked for cleartext", PrivateNetwork.isAllowedCleartextHost(ip))
        }
    }

    @Test fun hostnamesAllowOnlyLocalhostAndMdnsLocal() {
        assertTrue(PrivateNetwork.isAllowedCleartextHost("localhost"))
        assertTrue(PrivateNetwork.isAllowedCleartextHost("LOCALHOST"))
        assertTrue(PrivateNetwork.isAllowedCleartextHost("my-mac.local"))
        assertTrue(PrivateNetwork.isAllowedCleartextHost("workstation-2.local"))
        assertTrue(PrivateNetwork.isAllowedCleartextHost("[::1]"))
        assertTrue(PrivateNetwork.isAllowedCleartextHost("[fd00::1]"))

        assertFalse(PrivateNetwork.isAllowedCleartextHost(""))
        assertFalse(PrivateNetwork.isAllowedCleartextHost(".local"))
        assertFalse(PrivateNetwork.isAllowedCleartextHost("example.com"))
        assertFalse(PrivateNetwork.isAllowedCleartextHost("danielodea.com"))
        assertFalse(PrivateNetwork.isAllowedCleartextHost("local.example.com"))
        assertFalse(PrivateNetwork.isAllowedCleartextHost("evil.local.example.com"))
    }

    @Test fun defaultHttpClientBlocksCleartextToPublicDomainAndIp() {
        val client = LivePadClient.defaultHttpClient()
        for (url in listOf("http://example.com/health", "http://8.8.8.8:7777/health", "http://danielodea.com/")) {
            try {
                client.newCall(Request.Builder().url(url).build()).execute().close()
                fail("expected cleartext call to $url to be blocked")
            } catch (e: IOException) {
                assertTrue("unexpected error for $url: ${e.message}", e.message.orEmpty().contains("private", ignoreCase = true))
            }
        }
    }

    @Test fun defaultHttpClientAllowsCleartextToLoopbackAndBlocksRedirectToPublicHost() {
        val server = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
        val port = server.localPort
        val worker = thread(isDaemon = true) {
            repeat(2) {
                server.accept().use { sock ->
                    val line = sock.getInputStream().bufferedReader().readLine().orEmpty()
                    val out = sock.getOutputStream()
                    if (line.startsWith("GET /ok ")) {
                        out.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".toByteArray())
                    } else {
                        out.write("HTTP/1.1 302 Found\r\nLocation: http://example.com/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                    }
                    out.flush()
                }
            }
        }
        try {
            val client = LivePadClient.defaultHttpClient()
            client.newCall(Request.Builder().url("http://127.0.0.1:$port/ok").build()).execute().use { resp ->
                assertEquals(200, resp.code)
                assertEquals("ok", resp.body.string())
            }
            try {
                client.newCall(Request.Builder().url("http://127.0.0.1:$port/redir").build()).execute().close()
                fail("expected cleartext redirect to public host to be blocked")
            } catch (e: IOException) {
                assertTrue("unexpected redirect error: ${e.message}", e.message.orEmpty().contains("private", ignoreCase = true))
            }
        } finally {
            server.close()
            worker.join(2000)
        }
    }
}
