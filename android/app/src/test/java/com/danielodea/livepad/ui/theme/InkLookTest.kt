package com.danielodea.livepad.ui.theme

import com.danielodea.livepad.data.LocalRender
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/** One highlighter opacity for every renderer: shared/fixtures/look-ink.json (web, server frames, Android). */
class InkLookTest {
    private val dir = File(System.getProperty("livepad.fixtures") ?: "../../shared/fixtures")
    private val alpha = Json.parseToJsonElement(File(dir, "look-ink.json").readText()).jsonObject["highlighterAlpha"]!!.jsonPrimitive.double

    @Test fun liveCanvasHighlighterMatchesTheSharedOpacity() {
        assertEquals(alpha, LP.HIGHLIGHTER_ALPHA / 255.0, 0.5 / 255.0)
    }

    @Test fun localRenderHighlighterMatchesTheSharedOpacity() {
        assertEquals(alpha, LocalRender.HIGHLIGHTER_ALPHA, 1e-9)
    }
}
