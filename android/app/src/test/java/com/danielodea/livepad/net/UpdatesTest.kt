package com.danielodea.livepad.net

import com.danielodea.livepad.core.AppVersion
import com.danielodea.livepad.core.UpdateRule
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetSocketAddress

class UpdatesTest {
    private val asked = mutableListOf<Pair<String, Map<String, List<String>>>>()
    private var answer: Pair<Int, String> = 200 to ""
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/") { x ->
            asked += x.requestURI.toString() to x.requestHeaders.toMap()
            val b = answer.second.toByteArray()
            x.sendResponseHeaders(answer.first, if (b.isEmpty()) -1 else b.size.toLong())
            x.responseBody.use { it.write(b) }
        }
        start()
    }
    private val updates = Updates(LivePadClient.defaultHttpClient(), "http://127.0.0.1:${server.address.port}/livepad/version.json")
    @After fun stop() = server.stop(0)

    private val file = """{"android":{"versionCode":6,"versionName":"1.1.0","url":"https://danielodea.com/livepad/","notes":"x"},"desktop":{"version":"1.1.0"}}"""

    @Test fun readsTheFileAndSaysNothingAboutThisPhone() = runBlocking {
        answer = 200 to file
        assertEquals(AppVersion(6, "1.1.0", "https://danielodea.com/livepad/"), updates.newest())
        val (path, headers) = asked.single()
        assertEquals("/livepad/version.json", path)
        assertEquals(setOf("accept-encoding", "connection", "host", "user-agent"), headers.keys.map { it.lowercase() }.toSet())
        assertTrue(headers.entries.first { it.key.equals("user-agent", true) }.value.single().startsWith("okhttp/"))
    }

    @Test fun aMissingOrOddFileIsNoNews() = runBlocking {
        answer = 404 to "not here"
        assertNull(updates.newest())
        for (odd in listOf("", "<html>", "[]", "{}", """{"android":{}}""", """{"android":{"versionCode":0,"versionName":"1"}}""")) {
            answer = 200 to odd
            assertNull(odd, updates.newest())
        }
        server.stop(0)
        assertNull(updates.newest())
    }

    @Test fun onlyAHigherCodeIsNewer() {
        val v = AppVersion(6, "1.1.0")
        assertEquals(v, UpdateRule.newer(v, 5))
        assertNull(UpdateRule.newer(v, 6))
        assertNull(UpdateRule.newer(v, 7))
        assertNull(UpdateRule.newer(null, 5))
    }

    @Test fun atMostOnceADay() {
        val day = UpdateRule.EVERY_MS
        assertTrue(UpdateRule.due(5 * day, null))
        assertFalse(UpdateRule.due(5 * day, 5 * day - 1))
        assertTrue(UpdateRule.due(5 * day, 4 * day))
        assertTrue("the clock was set back", UpdateRule.due(4 * day, 5 * day))
    }

    @Test fun theLineLeadsToLivePadsOwnPageOnly() {
        assertEquals("https://danielodea.com/livepad/", UpdateRule.page(AppVersion(6, "1", "https://example.com/x.apk")))
        assertEquals("https://danielodea.com/livepad/", UpdateRule.page(AppVersion(6, "1")))
        assertEquals("https://danielodea.com/livepad/new/", UpdateRule.page(AppVersion(6, "1", "https://danielodea.com/livepad/new/")))
    }

    @Test fun keptBetweenDays() {
        val v = AppVersion(6, "1.1.0", "https://danielodea.com/livepad/")
        assertEquals(v, UpdateRule.decode(UpdateRule.encode(v)))
        assertNull(UpdateRule.decode("nonsense"))
        assertNull(UpdateRule.decode(null))
    }
}
