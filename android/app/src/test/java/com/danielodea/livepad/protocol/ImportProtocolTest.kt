package com.danielodea.livepad.protocol

import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Round 2 (P): session.import and speechAvailable against the shared fixtures. */
class ImportProtocolTest {
    private val dir = File(System.getProperty("livepad.fixtures") ?: "../../shared/fixtures")
    private fun read(name: String) = Protocol.json.parseToJsonElement(File(dir, name).readText()).jsonObject

    @Test fun importFixtureDecodesToTheSessionItCarries() {
        val msg = Protocol.decodeClientObject(read("c2s-session.import.json")) as SessionImport
        assertEquals("phone", msg.role)
        assertEquals("ses_a1b2c3d4e5f6", msg.session.id)
        assertEquals("Kitchen shelf", msg.session.title)
        assertNull(msg.session.project)
        assertEquals(listOf("pg_l1", "pg_l2"), msg.session.pages.map { it.id })
        assertEquals("Side view", msg.session.pages[1].title)
        assertEquals("pg_l2", msg.session.currentPageId)
        assertEquals(listOf("st_l1", "st_l2"), msg.session.strokes.map { it.id })
        assertEquals("highlighter", msg.session.strokes[1].tool)
        assertEquals(listOf("segp_l1", "segp_l2"), msg.session.segments!!.map { it.id })
        assertEquals(1765400000250, msg.session.segments!![0].words[1].t0)
    }

    @Test fun importEncodesWithTypeAndNoNullFields() {
        val session = ImportedSession("ses_abc123", pages = listOf(Page("pg_1", 0.75)), currentPageId = "pg_1", strokes = emptyList())
        val obj = Protocol.encodeClientObject(SessionImport("phone", "android-1", 5.0, session))
        assertEquals("session.import", obj["type"].toString().trim('"'))
        val s = obj["session"]!!.jsonObject
        assertFalse("title" in s)
        assertFalse("project" in s)
        assertFalse("segments" in s)
        assertEquals(session, (Protocol.decodeClientObject(obj) as SessionImport).session)
    }

    @Test fun stateSaysWhenTheComputerHasNoSpeech() {
        val st = Protocol.json.decodeFromJsonElement(SessionState.serializer(), read("state-full.json"))
        assertEquals(false, st.speechAvailable)
        val minimal = Protocol.json.decodeFromJsonElement(SessionState.serializer(), read("state-minimal.json"))
        assertNull(minimal.speechAvailable)
        assertTrue("speechAvailable" !in Protocol.json.encodeToJsonElement(SessionState.serializer(), minimal).jsonObject)
    }

    /** Round 8: whether an AI session is there; a computer from before does not say, and that stays unsaid. */
    @Test fun stateSaysWhetherAnAiSessionIsConnected() {
        val st = Protocol.json.decodeFromJsonElement(SessionState.serializer(), read("state-full.json"))
        assertEquals(true, st.agentConnected)
        val minimal = Protocol.json.decodeFromJsonElement(SessionState.serializer(), read("state-minimal.json"))
        assertNull(minimal.agentConnected)
        assertTrue("agentConnected" !in Protocol.json.encodeToJsonElement(SessionState.serializer(), minimal).jsonObject)
    }

    /** Round 8: whether the pictures come from a GPU of the computer's own. */
    @Test fun stateSaysWhetherTheComputerHasItsOwnGpu() {
        val st = Protocol.json.decodeFromJsonElement(SessionState.serializer(), read("state-full.json"))
        assertEquals(true, st.ownGpu)
        val minimal = Protocol.json.decodeFromJsonElement(SessionState.serializer(), read("state-minimal.json"))
        assertNull(minimal.ownGpu)
        assertTrue("ownGpu" !in Protocol.json.encodeToJsonElement(SessionState.serializer(), minimal).jsonObject)
    }

    /** Round 3 (C): the speech cleanup switch is optional; absent stays absent when re-encoded. */
    @Test fun settingsCarryTheSpeechCleanupSwitch() {
        val st = Protocol.json.decodeFromJsonElement(SessionState.serializer(), read("state-full.json"))
        assertEquals(false, st.settings?.speechCleanup)
        val s = Protocol.json.decodeFromJsonElement(ServerSettings.serializer(), read("s2c-settings.json").jsonObject["settings"]!!)
        assertNull(s.speechCleanup)
        assertTrue("speechCleanup" !in Protocol.json.encodeToJsonElement(ServerSettings.serializer(), s).jsonObject)
    }
}
