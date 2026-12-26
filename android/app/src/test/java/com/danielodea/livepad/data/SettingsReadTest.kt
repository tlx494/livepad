package com.danielodea.livepad.data

import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.mutablePreferencesOf
import androidx.datastore.preferences.core.stringPreferencesKey
import com.danielodea.livepad.core.AppVersion
import com.danielodea.livepad.core.Edge
import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.core.PenButton
import com.danielodea.livepad.core.Pressure
import com.danielodea.livepad.core.SheetAt
import com.danielodea.livepad.core.StripPrefs
import org.junit.Assert.assertEquals
import org.junit.Test

class SettingsReadTest {
    @Test fun emptyStoreMeansUnpairedDefaults() {
        assertEquals(AppSettings(null, true, StripPrefs()), Settings.read(mutablePreferencesOf()))
    }

    @Test fun readsPairingFingerDrawAndStrip() {
        val p = mutablePreferencesOf(
            stringPreferencesKey("host") to "192.168.1.102:7777",
            stringPreferencesKey("token") to "tok",
            stringPreferencesKey("name") to "mac.local:7777",
            booleanPreferencesKey("finger_draw") to true,
            stringPreferencesKey("strip_portrait") to "TOP",
            stringPreferencesKey("strip_landscape") to "LEFT",
        )
        assertEquals(
            AppSettings(Pairing("192.168.1.102:7777", "tok", "mac.local:7777"), true, StripPrefs(Edge.TOP, Edge.LEFT)),
            Settings.read(p),
        )
    }

    @Test fun aHostWithoutATokenIsNotAPairingAndBadEdgesFallBack() {
        val p = mutablePreferencesOf(
            stringPreferencesKey("host") to "192.168.1.102:7777",
            stringPreferencesKey("strip_portrait") to "SIDEWAYS",
        )
        assertEquals(AppSettings(null, true, StripPrefs()), Settings.read(p))
    }

    @Test fun oneFingerDrawsUnlessSwitchedOff() {
        assertEquals(true, Settings.read(mutablePreferencesOf()).fingerDraw)
        assertEquals(false, Settings.read(mutablePreferencesOf(booleanPreferencesKey("finger_draw") to false)).fingerDraw)
    }

    @Test fun readsThemeAndFallsBackToSystem() {
        assertEquals(ThemeMode.DARK, Settings.read(mutablePreferencesOf(stringPreferencesKey("theme") to "DARK")).theme)
        assertEquals(ThemeMode.SYSTEM, Settings.read(mutablePreferencesOf(stringPreferencesKey("theme") to "PURPLE")).theme)
    }

    @Test fun readsWhereThePanelStoodAndTheNewestVersion() {
        val p = Settings.read(mutablePreferencesOf(stringPreferencesKey("sheet") to "HIGH", stringPreferencesKey("sheet_side") to "LOW",
            stringPreferencesKey("latest_version") to """{"versionCode":6,"versionName":"1.1.0"}""", longPreferencesKey("latest_version_at") to 7L))
        assertEquals(AppSettings(sheet = SheetAt.HIGH, sheetSide = SheetAt.LOW, latest = AppVersion(6, "1.1.0"), latestAt = 7), p)
        assertEquals(AppSettings(), Settings.read(mutablePreferencesOf(stringPreferencesKey("sheet") to "UP", stringPreferencesKey("latest_version") to "?")))
    }

    @Test fun readsThePenAndFallsBack() {
        val p = Settings.read(mutablePreferencesOf(stringPreferencesKey("pen_button") to "EXAMINE", stringPreferencesKey("pressure") to "LIGHT",
            booleanPreferencesKey("keep_on") to false, stringPreferencesKey("speech_language") to "en-GB"))
        assertEquals(AppSettings(penButton = PenButton.EXAMINE, pressure = Pressure.LIGHT, keepOn = false, speechLanguage = "en-GB"), p)
        assertEquals(AppSettings(), Settings.read(mutablePreferencesOf(stringPreferencesKey("pen_button") to "JUMP", stringPreferencesKey("pressure") to "7")))
    }
}
