package com.danielodea.livepad.protocol

import com.danielodea.livepad.core.AudioFrame
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Every file in shared/fixtures must parse with the Kotlin mirror and re-serialise to the same JSON. */
class FixturesTest {
    private val dir = File(System.getProperty("livepad.fixtures") ?: "../../shared/fixtures")

    private fun fixtures(prefix: String = ""): List<File> =
        dir.listFiles { f -> f.name.endsWith(".json") && f.name.startsWith(prefix) }?.sortedBy { it.name }.orEmpty()

    private fun read(f: File) = Protocol.json.parseToJsonElement(f.readText()).jsonObject

    @Test fun fixturesExist() {
        assertTrue("no fixtures at $dir", fixtures().size >= 10)
    }

    @Test fun everyClientFixtureRoundTrips() {
        val seen = HashSet<String>()
        for (f in fixtures("c2s-")) {
            val obj = read(f)
            val msg = Protocol.decodeClientObject(obj)
            assertNotNull("${f.name} did not decode", msg)
            seen += Protocol.typeOf(msg!!)
            assertJsonEquals(f.name, obj, Protocol.encodeClientObject(msg))
        }
        assertEquals("client types without a fixture", Protocol.knownClientTypes, seen)
    }

    @Test fun everyServerFixtureDecodesAndRoundTrips() {
        val seen = HashSet<String>()
        for (f in fixtures("s2c-")) {
            val obj = read(f)
            val msg = Protocol.decodeServerObject(obj)
            assertNotNull("${f.name} did not decode", msg)
            seen += obj["type"]!!.jsonPrimitive.content
            assertJsonEquals(f.name, obj, Protocol.encodeServerObject(msg!!))
        }
        assertEquals("server types without a fixture", Protocol.knownServerTypes, seen)
    }

    @Test fun stateFixturesRoundTrip() {
        val files = fixtures("state-")
        assertTrue(files.isNotEmpty())
        for (f in files) {
            val obj = read(f)
            val st = Protocol.json.decodeFromJsonElement(SessionState.serializer(), obj)
            assertJsonEquals(f.name, obj, Protocol.json.encodeToJsonElement(SessionState.serializer(), st))
        }
    }

    /** Round 5: the bodies of the sync and trash routes. */
    @Test fun syncFixturesRoundTrip() {
        fun <T> check(name: String, ser: kotlinx.serialization.KSerializer<T>) {
            val raw = Protocol.json.parseToJsonElement(File(dir, name).readText())
            assertJsonEquals(name, raw, Protocol.json.encodeToJsonElement(ser, Protocol.json.decodeFromJsonElement(ser, raw)))
        }
        check("sync-list.json", SyncList.serializer())
        check("sync-session.json", SyncSession.serializer())
        check("sync-push.json", SyncPush.serializer())
        check("sync-result.json", SyncPushResult.serializer())
        check("trash-list.json", kotlinx.serialization.builtins.ListSerializer(TrashItem.serializer()))
        val push = Protocol.json.decodeFromString(SyncPush.serializer(), File(dir, "sync-push.json").readText())
        assertTrue("an op did not decode", push.ops.all { it.message() != null })
    }

    @Test fun audioFrameFixtureMatchesEncoder() {
        val obj = read(File(dir, "audio-frame.json"))
        val pcm = obj["pcm"]!!.jsonArray.map { it.jsonPrimitive.long.toInt().toShort() }.toShortArray()
        val frame = AudioFrame.encode(obj["t"]!!.jsonPrimitive.long, obj["seq"]!!.jsonPrimitive.long, pcm, pcm.size)
        assertEquals(obj["hex"]!!.jsonPrimitive.content, frame.joinToString("") { "%02x".format(it) })
    }

    companion object {
        /** JSON equality where 18 == 18.0 and absent == null is NOT accepted (no dropped fields). */
        fun assertJsonEquals(where: String, expected: JsonElement, actual: JsonElement, path: String = "$") {
            when (expected) {
                is JsonObject -> {
                    val a = actual as? JsonObject ?: throw AssertionError("$where $path: expected object, got $actual")
                    assertEquals("$where $path keys", expected.keys, a.keys)
                    for (k in expected.keys) assertJsonEquals(where, expected[k]!!, a[k]!!, "$path.$k")
                }
                is JsonArray -> {
                    val a = actual as? JsonArray ?: throw AssertionError("$where $path: expected array, got $actual")
                    assertEquals("$where $path size", expected.size, a.size)
                    expected.indices.forEach { assertJsonEquals(where, expected[it], a[it], "$path[$it]") }
                }
                is JsonNull -> assertEquals("$where $path", JsonNull, actual)
                is JsonPrimitive -> {
                    val a = actual as? JsonPrimitive ?: throw AssertionError("$where $path: expected primitive, got $actual")
                    if (expected.isString) assertEquals("$where $path", expected.contentOrNull, a.contentOrNull)
                    else if (expected.doubleOrNull != null) assertEquals("$where $path", expected.doubleOrNull!!, a.doubleOrNull ?: Double.NaN, 1e-9)
                    else assertEquals("$where $path", expected.content, a.content)
                }
            }
        }
    }
}
