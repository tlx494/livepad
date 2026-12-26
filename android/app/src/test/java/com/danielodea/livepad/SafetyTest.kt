package com.danielodea.livepad

import com.danielodea.livepad.diag.LpLog
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import java.util.Properties
import javax.xml.parsers.DocumentBuilderFactory

/**
 * Release safety and packaging guardrails (round 8 R):
 * exported components, permissions, backup exclusion of pairing token, debuggable off,
 * silent release logging, single OkHttpClient, single version source, and R8 enabled.
 */
class SafetyTest {
    private val androidNs = "http://schemas.android.com/apk/res/android"
    private val toolsNs = "http://schemas.android.com/tools"

    private fun parseXml(path: String): Element {
        val f = File(path)
        assertTrue("missing $path from ${File(".").absolutePath}", f.isFile)
        val factory = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
        return factory.newDocumentBuilder().parse(f).documentElement
    }

    private fun elements(root: Element, tag: String): List<Element> {
        val list = root.getElementsByTagName(tag)
        return (0 until list.length).map { list.item(it) as Element }
    }

    @Test fun onlyMainActivityIsExportedInMainManifest() {
        val manifest = parseXml("src/main/AndroidManifest.xml")
        val exported = mutableListOf<String>()
        for (tag in listOf("activity", "activity-alias", "service", "receiver", "provider")) {
            for (el in elements(manifest, tag)) {
                if (el.getAttributeNS(toolsNs, "node") == "remove") continue
                val name = el.getAttributeNS(androidNs, "name")
                val exp = el.getAttributeNS(androidNs, "exported")
                assertTrue("$tag $name must explicitly set android:exported", exp == "true" || exp == "false")
                if (exp == "true") exported += "$tag:$name"
            }
        }
        assertEquals(listOf("activity:.MainActivity"), exported)
    }

    @Test fun mainManifestHasNoOverlayOrFullScreenIntentPermissions() {
        val manifest = parseXml("src/main/AndroidManifest.xml")
        val perms = elements(manifest, "uses-permission").map { it.getAttributeNS(androidNs, "name") }
        assertFalse("SYSTEM_ALERT_WINDOW must not be in main manifest", "android.permission.SYSTEM_ALERT_WINDOW" in perms)
        assertFalse("USE_FULL_SCREEN_INTENT must not be in main manifest", "android.permission.USE_FULL_SCREEN_INTENT" in perms)
    }

    @Test fun mainManifestIsNotDebuggableAndDisablesBackup() {
        val manifest = parseXml("src/main/AndroidManifest.xml")
        val app = elements(manifest, "application").single()
        assertFalse(
            "android:debuggable must never be true in main manifest",
            app.getAttributeNS(androidNs, "debuggable").equals("true", ignoreCase = true),
        )
        assertEquals("false", app.getAttributeNS(androidNs, "allowBackup"))
        assertEquals("@xml/backup_rules", app.getAttributeNS(androidNs, "fullBackupContent"))
        assertEquals("@xml/data_extraction_rules", app.getAttributeNS(androidNs, "dataExtractionRules"))
    }

    @Test fun backupRulesExcludeDatastorePairingToken() {
        val full = parseXml("src/main/res/xml/backup_rules.xml")
        val fullExcluded = elements(full, "exclude").map { it.getAttribute("domain") to it.getAttribute("path") }
        assertTrue("backup_rules.xml must exclude datastore/", ("file" to "datastore/") in fullExcluded)

        val rules = parseXml("src/main/res/xml/data_extraction_rules.xml")
        val cloud = elements(rules, "cloud-backup").single()
        val cloudExcluded = elements(cloud, "exclude").map { it.getAttribute("domain") to it.getAttribute("path") }
        assertTrue("cloud-backup must exclude datastore/ or all files", ("file" to "datastore/") in cloudExcluded || ("file" to ".") in cloudExcluded)

        val d2d = elements(rules, "device-transfer").single()
        val d2dExcluded = elements(d2d, "exclude").map { it.getAttribute("domain") to it.getAttribute("path") }
        assertTrue("device-transfer must exclude datastore/", ("file" to "datastore/") in d2dExcluded)
    }

    @Test fun releaseLogsContainNoDirectLogcatCallsAndRedactTokens() {
        val root = File("src/main/java/com/danielodea/livepad")
        assertTrue("sources not found", root.isDirectory)
        val allowedFiles = setOf("Diag.kt", "LpLog.kt")
        val directLog = Regex("""\bLog\.[vdiwe]\(|\bLog\.wtf\(|\bprintln\(|\.printStackTrace\(""")
        val bad = root.walkTopDown().filter { it.isFile && it.extension == "kt" && it.name !in allowedFiles }.flatMap { f ->
            f.readLines().mapIndexedNotNull { i, raw ->
                val line = raw.trim()
                if (line.startsWith("//") || line.startsWith("*")) null
                else if (directLog.containsMatchIn(line)) "${f.name}:${i + 1}: $line" else null
            }
        }.toList()
        assertEquals("Direct logcat/stdout calls bypass release log silencing", emptyList<String>(), bad)

        assertEquals(
            "failed ws://192.168.1.5:7777/ws?token=[redacted]&v=1",
            LpLog.redact("failed ws://192.168.1.5:7777/ws?token=supersecret999&v=1"),
        )
    }

    @Test fun onlyLivePadClientConstructsOkHttpClient() {
        val root = File("src/main/java/com/danielodea/livepad")
        val builders = root.walkTopDown().filter { it.isFile && it.extension == "kt" }.filter { f ->
            "OkHttpClient.Builder(" in f.readText()
        }.map { it.name }.toList()
        assertEquals(listOf("LivePadClient.kt"), builders)
    }

    @Test fun versionComesFromSingleVersionPropertiesFile() {
        val propsFile = File("../version.properties")
        assertTrue("missing android/version.properties", propsFile.isFile)
        val props = Properties().apply { propsFile.inputStream().use { load(it) } }
        val code = props.getProperty("versionCode")?.trim()?.toIntOrNull()
        val name = props.getProperty("versionName")?.trim()
        assertTrue("versionCode must be positive int, got $code", code != null && code >= 5)
        assertEquals("1.0.0", name)

        val gradle = File("build.gradle.kts").readText()
        assertFalse("build.gradle.kts must not hardcode versionCode", Regex("""versionCode\s*=\s*\d+""").containsMatchIn(gradle))
        assertFalse("build.gradle.kts must not hardcode versionName", Regex("""versionName\s*=\s*"[^"]+"""").containsMatchIn(gradle))
        assertTrue("build.gradle.kts must enable R8", "isMinifyEnabled = true" in gradle)
        assertTrue("build.gradle.kts must enable resource shrinking", "isShrinkResources = true" in gradle)
        assertTrue("build.gradle.kts must disable debuggable in release", "isDebuggable = false" in gradle)
        assertTrue("proguard-rules.pro must exist", File("proguard-rules.pro").isFile)
    }
}
