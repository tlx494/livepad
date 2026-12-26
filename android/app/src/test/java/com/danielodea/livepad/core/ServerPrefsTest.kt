package com.danielodea.livepad.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Test

class ServerPrefsTest {
    private fun obj(s: String) = Json.parseToJsonElement(s) as JsonObject

    @Test fun readsAllFieldsAndIgnoresUnknown() {
        val p = ServerPrefs.from(obj("""{"options":4,"warmOnOpen":false,"capSessionAud":5,"capDayAud":20,"penIdleMs":1500,"secondGpu":true,"extra":1}"""))
        assertEquals(ServerPrefs(4, false, 5.0, 20.0, 1500, true), p)
    }

    @Test fun missingOrWrongTypedFieldsFallBack() {
        assertEquals(ServerPrefs(), ServerPrefs.from(obj("""{"options":"many","secondGpu":null}""")))
    }

    @Test fun speechCleanupDefaultsOnAndRoundTrips() {
        assertEquals(true, ServerPrefs().speechCleanup)
        assertEquals(false, ServerPrefs.from(obj("""{"speechCleanup":false}""")).speechCleanup)
        val a = ServerPrefs()
        assertEquals(obj("""{"speechCleanup":false}"""), a.copy(speechCleanup = false).diff(a))
    }

    @Test fun diffSendsOnlyChangedFields() {
        val a = ServerPrefs()
        assertEquals(obj("""{"options":2,"penIdleMs":800}"""), a.copy(options = 2, penIdleMs = 800).diff(a))
        assertEquals(obj("{}"), a.diff(a))
    }
}
