package com.danielodea.livepad.net

import com.danielodea.livepad.core.PairLink
import com.danielodea.livepad.core.Pairing
import kotlinx.coroutines.runBlocking
import okhttp3.Dns
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.net.UnknownHostException
import kotlin.concurrent.thread

class PairApiTest {
    private val api = PairApi(OkHttpClient())
    private val health = "200" to """{"ok":true,"version":"0.3.0","computerId":"cmp_0123456789abcdef"}"""

    /** A tiny server: [answer] gets the request line, headers and body, and gives status and JSON. */
    private fun withServer(answer: (String) -> Pair<String, String>, block: suspend (host: String) -> Unit) = ServerSocket(0).use { server ->
        thread(isDaemon = true) {
            while (!server.isClosed) runCatching {
                server.accept().use { s ->
                    val r = s.getInputStream().bufferedReader()
                    val head = StringBuilder()
                    while (true) { val l = r.readLine() ?: break; if (l.isEmpty()) break; head.append(l).append('\n') }
                    val n = Regex("(?i)content-length: (\\d+)").find(head)?.groupValues?.get(1)?.toInt() ?: 0
                    repeat(n) { head.append(r.read().toChar()) }
                    val (code, body) = answer(head.toString())
                    s.getOutputStream().write("HTTP/1.1 $code X\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray())
                }
            }
        }
        runBlocking { block("127.0.0.1:${server.localPort}") }
    }

    private fun why(r: PairResult) = (r as PairResult.Failed).why

    @Test fun aScannedKeyIsCheckedBeforeItIsKept() = withServer({
        when { it.startsWith("GET /healthz") -> health; "Bearer good" in it -> "200" to "{}"; else -> "401" to "no" }
    }) { host ->
        assertEquals(PairResult.Ok(Pairing(host, "good")), api.withKey(Pairing(host, "good")))
        assertEquals(PairProblem.REFUSED, why(api.withKey(Pairing(host, "old"))))
        // the address is gone but the name still answers
        val closed = ServerSocket(0).use { it.localPort }
        assertTrue(api.withKey(Pairing("127.0.0.1:$closed", "good", host)) is PairResult.Ok)
        assertEquals(PairProblem.UNREACHABLE, why(api.withKey(Pairing("127.0.0.1:$closed", "good"))))
    }

    @Test fun sixDigitsBecomeThePairing() = withServer({
        when {
            it.startsWith("GET /healthz") -> health
            !it.startsWith("POST /api/pair") -> "404" to ""
            "\"code\":\"048213\"" in it && "\"deviceName\":\"Phone\"" in it -> "200" to """{"token":"k","computerId":"cmp_0123456789abcdef","computerName":"My-Mac"}"""
            "\"999999\"" in it -> "429" to """{"error":"wait","waitS":30}"""
            else -> "403" to """{"error":"wrong_code"}"""
        }
    }) { host ->
        assertEquals(PairResult.Ok(Pairing(host, "k", "My-Mac.local:${host.substringAfter(':')}")), api.withCode(host, "048213", "Phone"))
        assertEquals(PairResult.Failed(PairProblem.WRONG_CODE), api.withCode(host, "111111", "Phone"))
        assertEquals(PairResult.Failed(PairProblem.WAIT, 30), api.withCode(host, "999999", "Phone"))
    }

    @Test fun aScannedSecretIsTradedOnceAtTheAddressThatAnswers() {
        val asked = mutableListOf<String>()
        withServer({
            synchronized(asked) { asked += it }
            when {
                it.startsWith("GET /healthz") -> health
                "\"code\":\"once\"" in it && synchronized(asked) { asked.count { a -> a.startsWith("POST") } } == 1 -> "200" to """{"token":"k","computerId":"cmp_0123456789abcdef","computerName":"My-Mac"}"""
                else -> "403" to """{"error":"wrong_code"}"""
            }
        }) { host ->
            // two addresses of one computer: the secret is good once, so it goes to one of them
            val twice = PairLink(host, host.replace("127.0.0.1", "localhost"), code = "once")
            assertEquals(PairResult.Ok(twice.with("k")), api.withLink(twice, "Phone"))
            assertEquals(1, synchronized(asked) { asked.count { it.startsWith("POST /api/pair") } })
            // the same picture again
            assertEquals(PairProblem.REFUSED, why(api.withLink(twice, "Phone")))
            val closed = ServerSocket(0).use { it.localPort }
            assertEquals(PairProblem.UNREACHABLE, why(api.withLink(PairLink("127.0.0.1:$closed", code = "once"), "Phone")))
        }
    }

    @Test fun anOlderComputersCodeHoldsTheKey() = withServer({
        when { it.startsWith("GET /healthz") -> health; "Bearer good" in it -> "200" to "{}"; else -> "401" to "no" }
    }) { host -> assertEquals(PairResult.Ok(Pairing(host, "good")), api.withLink(PairLink(host, token = "good"), "Phone")) }

    @Test fun neitherKeyNorDigitsGoToSomethingElse() {
        val asked = mutableListOf<String>()
        withServer({ synchronized(asked) { asked += it }; "200" to "<html>a router</html>" }) { host ->
            assertEquals(PairProblem.NOT_LIVEPAD, why(api.withKey(Pairing(host, "secret"))))
            assertEquals(PairProblem.NOT_LIVEPAD, why(api.withCode(host, "048213", "Phone")))
            assertEquals(PairProblem.NOT_LIVEPAD, why(api.withLink(PairLink(host, code = "once-only"), "Phone")))
        }
        assertFalse(asked.any { "secret" in it || "048213" in it || "once-only" in it })
    }

    @Test fun aServerFromBeforeSixDigitsIsNamedAsSuch() = withServer({ if (it.startsWith("GET /healthz")) health else "404" to "Not found" }) { host ->
        assertEquals(PairProblem.OUTDATED, why(api.withCode(host, "048213", "Phone")))
    }

    @Test fun aSlowNameLookupDoesNotHoldUpTheAddressThatAnswers() = withServer({ if (it.startsWith("GET /healthz")) health else "200" to "{}" }) { host ->
        // a phone that cannot look up `.local` names waits seconds, and nothing can interrupt the wait
        val http = OkHttpClient.Builder().dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> {
                if (!hostname.endsWith(".local")) return Dns.SYSTEM.lookup(hostname)
                val end = System.nanoTime() + 2_000_000_000
                while (System.nanoTime() < end) runCatching { Thread.sleep(20) }
                throw UnknownHostException(hostname)
            }
        }).build()
        for (p in listOf(Pairing(host, "k", "my-mac.local:1"), Pairing("my-mac.local:1", "k", host))) {
            val t = System.nanoTime()
            assertTrue(PairApi(http).withKey(p) is PairResult.Ok)
            assertTrue((System.nanoTime() - t) / 1e6 < 1500)
        }
    }

    @Test fun aDeadAddressCostsNoMoreThanOneTimeout() {
        // it takes the connection and never answers, as an address with nothing behind it does
        ServerSocket(0).use { a -> ServerSocket(0).use { b ->
            val t = System.nanoTime()
            val r = runBlocking { PairApi(OkHttpClient(), timeoutMs = 600).withKey(Pairing("127.0.0.1:${a.localPort}", "k", "127.0.0.1:${b.localPort}")) }
            assertEquals(PairProblem.UNREACHABLE, why(r))
            assertTrue((System.nanoTime() - t) / 1e6 < 1100)
        } }
    }

    @Test fun aHostThatIsNoHostIsUnreachable() = runBlocking {
        assertEquals(PairProblem.UNREACHABLE, why(api.withCode("no such host", "048213", "Phone")))
    }
}

class FoundListTest {
    @Test fun oneComputerShowsOnce() {
        val f = FoundList()
        f.found("mac", FoundComputer("cmp_1", "Mac", "192.168.1.2:7777"))
        f.found("mac (2)", FoundComputer("cmp_1", "Mac", "10.0.0.2:7777"))
        f.found("pc", FoundComputer("cmp_2", "Desk", "192.168.1.3:7777"))
        assertEquals(listOf("Desk", "Mac"), f.list().map { it.name })
        f.lost("mac (2)")
        assertEquals("192.168.1.2:7777", f.list().last().host)
        f.lost("mac"); f.lost("pc")
        assertEquals(emptyList<FoundComputer>(), f.list())
    }

    @Test fun addressesAsTheClientNeedsThem() {
        assertEquals("192.168.1.2:7777", Discovery.host(InetAddress.getByName("192.168.1.2"), 7777))
        assertTrue(Discovery.host(InetAddress.getByName("fd00::2"), 7777).matches(Regex("\\[[0-9a-f:]+]:7777")))
    }
}
