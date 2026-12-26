package com.danielodea.livepad.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/**
 * Round 4: no string on the phone names an AI
 * provider, its models or its products. The word is "AI" or "AI analysis" (docs/voice.md).
 */
class WordingTest {
    private val provider = Regex("claude|anthropic|haiku|openai|chatgpt|gemini", RegexOption.IGNORE_CASE)

    /** Every string, plural and array item of a values file: name to text. */
    private fun strings(f: File): List<Pair<String, String>> {
        val root = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(f).documentElement
        return listOf("string", "item").flatMap { tag ->
            val nodes = root.getElementsByTagName(tag)
            (0 until nodes.length).map { nodes.item(it) as Element }
                .map { e -> (e.getAttribute("name").ifEmpty { (e.parentNode as Element).getAttribute("name") }) to e.textContent }
        }
    }

    private fun all(): List<Pair<String, String>> {
        val files = File("src/main/res").walkTopDown().filter { it.name.startsWith("strings") && it.extension == "xml" }.toList()
        assertTrue("no string tables found from ${File(".").absolutePath}", files.size >= 2)
        return files.flatMap(::strings)
    }

    @Test fun noStringNamesAnAiProvider() {
        assertEquals(emptyList<Pair<String, String>>(), all().filter { provider.containsMatchIn(it.second) })
    }

    @Test fun noStringNamesOneKindOfComputer() {
        assertEquals(emptyList<Pair<String, String>>(), all().filter { Regex("\\bthe Mac\\b").containsMatchIn(it.second) })
    }
}
