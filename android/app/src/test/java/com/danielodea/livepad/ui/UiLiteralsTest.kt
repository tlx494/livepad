package com.danielodea.livepad.ui

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * No English in UI code: every word a person reads comes from `strings.xml` or `strings_features.xml`
 * (`docs/voice.md`). Flags a string literal in `ui/` that looks like words: a capitalised word, or two words
 * with a space. Symbols, format patterns, keys and log lines pass. A line that truly needs one ends with
 * `// lp-literal-ok: <why>`.
 */
class UiLiteralsTest {
    private val literal = Regex("\"((?:[^\"\\\\]|\\\\.)*)\"")
    private val wordy = Regex("^[A-Z][a-z]{2,}|[A-Za-z]{2,} [A-Za-z]{2,}")
    private val interp = Regex("\\$\\{[^}]*\\}")
    private val skipLine = listOf(
        "Log.", "TAG", "require(", "check(", "error(", "throw ", "const val", "import ", "package ",
        "lp-literal-ok", "@OptIn", "@Suppress", "http", "\"image/", "\"application/", "Content-", "Authorization",
    )

    /** A path or file name (`Pictures/LivePad`, `thumb.jpg`): no spaces and a slash or a dot. */
    private fun isPath(s: String) = ' ' !in s && ('/' in s || Regex("\\.[a-z]{2,4}$").containsMatchIn(s))

    fun findings(root: File): List<String> = root.walkTopDown().filter { it.isFile && it.extension == "kt" }.flatMap { f ->
        f.readLines().mapIndexedNotNull { i, raw ->
            val line = raw.trim()
            if (line.startsWith("//") || line.startsWith("*") || line.startsWith("/*")) return@mapIndexedNotNull null
            if (skipLine.any { it in line }) return@mapIndexedNotNull null
            val code = line.substringBefore(" // ")
            val bad = literal.findAll(code).map { it.groupValues[1].replace(interp, " ") }.filter { wordy.containsMatchIn(it) && !isPath(it) }.toList()
            if (bad.isEmpty()) null else "${f.path}:${i + 1}: ${bad.joinToString()}"
        }
    }.toList()

    @Test fun detectorCatchesWordsAndPassesSymbols() {
        val tmp = kotlin.io.path.createTempDirectory("lit").toFile()
        try {
            File(tmp, "A.kt").writeText(
                """
                Text("Send to Claude")
                Text("Refine")
                Text("+")
                val p = "Pictures/LivePad"
                Text("${'$'}n")
                val f = "%d:%02d"
                animateColorAsState(c, label = "pill")
                // Text("Commented out")
                """.trimIndent(),
            )
            val found = findings(tmp)
            assertTrue(found.toString(), found.size == 2)
        } finally { tmp.deleteRecursively() }
    }

    @Test fun uiCodeHasNoEnglishLiterals() {
        val root = File("src/main/java/com/danielodea/livepad/ui")
        assertTrue("ui sources not found from ${File(".").absolutePath}", root.isDirectory)
        val found = findings(root)
        assertTrue("English literals in UI code, move them to strings.xml:\n" + found.joinToString("\n"), found.isEmpty())
    }
}
