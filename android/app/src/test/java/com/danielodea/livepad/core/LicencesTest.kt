package com.danielodea.livepad.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Properties

/** The licence list in the app is the list of what the release app holds. Made by `android/tools/licences.py`. */
class LicencesTest {
    private val asset = Licences.parse(File("src/main/assets/${Licences.ASSET}").readText())!!

    @Test fun readsPartsAndTheirTexts() {
        val l = Licences.parse(
            """{"parts":[{"name":"a:b","version":"1","licence":"MIT","where":"app","text":0},{"name":"g:h","version":"2","licence":"Terms","where":"google","text":-1,"url":"https://x"},{"name":"c","version":"","licence":"","where":"inside","text":0}],"texts":["one\n\ntwo"]}""",
        )!!
        assertEquals("one\n\ntwo", l.textOf(l.parts[0]))
        assertNull(l.textOf(l.parts[1]))
        assertEquals(listOf("1, MIT", "2, Terms", ""), l.parts.map { it.about })
        assertEquals("Google's own terms are not open source", 2, l.openSource)
        assertEquals(listOf("app", "google", "inside"), l.groups.map { it.first })
    }

    @Test fun aBrokenListIsNoList() = assertNull(Licences.parse("<html>"))

    @Test fun aLongTextComesInPieces() = assertEquals(listOf("a\nb", "  c"), Licences.pieces("a\nb\n\n\n  c\n"))

    @Test fun theListIsTheReleaseClasspath() {
        val file = File(System.getProperty("livepad.releaseParts") ?: error("run by Gradle, which lists the libraries"))
        val shipped = Properties().apply { file.inputStream().use { load(it) } }.getProperty("parts").split(" ").toSet()
        val listed = asset.parts.filter { it.where != "inside" && it.version.isNotEmpty() }.map { "${it.name}:${it.version}" }.toSet()
        assertTrue("Gradle listed nothing", shipped.size > 50)
        val help = "run ./gradlew :app:releaseParts, then python3 android/tools/licences.py"
        assertEquals("in the app but not in the list; $help", emptySet<String>(), shipped - listed)
        assertEquals("in the list but not in the app; $help", emptySet<String>(), listed - shipped)
    }

    @Test fun everyPartHasATextOrTheAddressOfItsTerms() {
        assertEquals(emptyList<String>(), asset.parts.filter { asset.textOf(it).isNullOrBlank() && it.url?.startsWith("https://") != true }.map { it.name })
        assertEquals("each text once, none unused", asset.texts.indices.toSet(), asset.parts.map { it.text }.filter { it >= 0 }.toSet())
        assertEquals(asset.texts.size, asset.texts.toSet().size)
    }

    @Test fun whatNoLibraryNamesIsThereToo() {
        val names = asset.parts.map { it.name }
        for (n in listOf("Figtree", "Material Symbols", "Protocol Buffers", "libyuv", "libtess2", "Public Suffix List")) assertTrue(n, n in names)
        assertTrue("Figtree's own text", asset.textOf(asset.parts.first { it.name == "Figtree" })!!.contains("The Figtree Project Authors"))
        assertTrue("Google's list of parts", asset.parts.any { it.where == "inside" })
    }
}
