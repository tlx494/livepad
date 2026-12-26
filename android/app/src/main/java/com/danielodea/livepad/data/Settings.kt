package com.danielodea.livepad.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.danielodea.livepad.core.AppVersion
import com.danielodea.livepad.core.Edge
import com.danielodea.livepad.core.Pairing
import com.danielodea.livepad.core.PenButton
import com.danielodea.livepad.core.Pressure
import com.danielodea.livepad.core.SheetAt
import com.danielodea.livepad.core.StripPrefs
import com.danielodea.livepad.core.UpdateRule
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import java.util.UUID

/** Light or dark: follow the phone, or fixed. Builder N's theme reads [AppSettings.theme]. */
enum class ThemeMode { SYSTEM, LIGHT, DARK }

/** What the UI reads: the Mac it is paired with, finger drawing, where the options strip sits, and the theme. */
data class AppSettings(
    val pairing: Pairing? = null,
    /** one finger draws and two move the page; off = one finger moves it */
    val fingerDraw: Boolean = true,
    val strip: StripPrefs = StripPrefs(),
    val theme: ThemeMode = ThemeMode.SYSTEM,
    val penButton: PenButton = PenButton.ERASE,
    val pressure: Pressure = Pressure.NORMAL,
    /** the screen stays on while a page is open */
    val keepOn: Boolean = true,
    /** what this phone listens for when it listens by itself; null = as the phone is set */
    val speechLanguage: String? = null,
    /** where the panel under the page stands; sideways it has its own place */
    val sheet: SheetAt = SheetAt.MIDDLE,
    val sheetSide: SheetAt = SheetAt.MIDDLE,
    /** the newest version the web page named, and when it was asked */
    val latest: AppVersion? = null,
    val latestAt: Long? = null,
)

private val Context.store: DataStore<Preferences> by preferencesDataStore(name = "settings")

/** Persistent settings in DataStore: pairing, a stable client id, the last session, and UI preferences. */
class Settings(private val context: Context) {
    private object K {
        val host = stringPreferencesKey("host")
        val name = stringPreferencesKey("name")
        val token = stringPreferencesKey("token")
        val clientId = stringPreferencesKey("client_id")
        val sessionId = stringPreferencesKey("session_id")
        val fingerDraw = booleanPreferencesKey("finger_draw")
        val stripPortrait = stringPreferencesKey("strip_portrait")
        val stripLandscape = stringPreferencesKey("strip_landscape")
        val theme = stringPreferencesKey("theme")
        val tool = stringPreferencesKey("tool")
        val penButton = stringPreferencesKey("pen_button")
        val pressure = stringPreferencesKey("pressure")
        val keepOn = booleanPreferencesKey("keep_on")
        val speechLanguage = stringPreferencesKey("speech_language")
        val sheet = stringPreferencesKey("sheet")
        val sheetSide = stringPreferencesKey("sheet_side")
        val latest = stringPreferencesKey("latest_version")
        val latestAt = longPreferencesKey("latest_version_at")
    }

    val flow: Flow<AppSettings> = context.store.data.map { p -> read(p) }

    suspend fun setPairing(p: Pairing?) {
        context.store.edit {
            if (p == null) {
                it.remove(K.host); it.remove(K.name); it.remove(K.token); it.remove(K.sessionId)
            } else {
                it[K.host] = p.host
                it[K.token] = p.token
                if (p.name.isNullOrBlank()) it.remove(K.name) else it[K.name] = p.name
            }
        }
    }

    suspend fun setFingerDraw(on: Boolean) {
        context.store.edit { it[K.fingerDraw] = on }
    }

    suspend fun setStrip(s: StripPrefs) {
        context.store.edit {
            it[K.stripPortrait] = s.portrait.name
            it[K.stripLandscape] = s.landscape.name
        }
    }

    suspend fun setTheme(t: ThemeMode) {
        context.store.edit { it[K.theme] = t.name }
    }

    suspend fun setPenButton(b: PenButton) { context.store.edit { it[K.penButton] = b.name } }
    suspend fun setPressure(p: Pressure) { context.store.edit { it[K.pressure] = p.name } }
    suspend fun setKeepOn(on: Boolean) { context.store.edit { it[K.keepOn] = on } }
    suspend fun setSpeechLanguage(tag: String?) { context.store.edit { if (tag == null) it.remove(K.speechLanguage) else it[K.speechLanguage] = tag } }

    suspend fun setSheet(at: SheetAt, side: Boolean) { context.store.edit { it[if (side) K.sheetSide else K.sheet] = at.name } }
    /** [v] null: the page did not answer, and what it said last stays. */
    suspend fun setLatest(v: AppVersion?, at: Long) { context.store.edit { it[K.latestAt] = at; if (v != null) it[K.latest] = UpdateRule.encode(v) } }

    /** Tool, colour and width ([ToolPrefs.encode]), so they survive a restart. */
    suspend fun setTool(encoded: String) {
        context.store.edit { it[K.tool] = encoded }
    }

    suspend fun tool(): String? = context.store.data.first()[K.tool]

    suspend fun setSessionId(id: String) {
        context.store.edit { it[K.sessionId] = id }
    }

    suspend fun sessionId(): String? = context.store.data.first()[K.sessionId]

    /** A stable id for this install, made on first use. */
    suspend fun clientId(): String {
        context.store.data.first()[K.clientId]?.let { return it }
        val id = "android-" + UUID.randomUUID().toString().take(8)
        context.store.edit { if (it[K.clientId] == null) it[K.clientId] = id }
        return context.store.data.first()[K.clientId] ?: id
    }

    companion object {
        fun read(p: Preferences): AppSettings {
            val host = p[K.host]
            val token = p[K.token]
            val pairing = if (host != null && token != null) Pairing(host, token, p[K.name]) else null
            fun edge(v: String?, d: Edge) = v?.let { runCatching { Edge.valueOf(it) }.getOrNull() } ?: d
            val strip = StripPrefs(edge(p[K.stripPortrait], StripPrefs().portrait), edge(p[K.stripLandscape], StripPrefs().landscape))
            val theme = p[K.theme]?.let { runCatching { ThemeMode.valueOf(it) }.getOrNull() } ?: ThemeMode.SYSTEM
            return AppSettings(
                pairing, p[K.fingerDraw] ?: true, strip, theme,
                penButton = PenButton.entries.firstOrNull { it.name == p[K.penButton] } ?: PenButton.ERASE,
                pressure = Pressure.entries.firstOrNull { it.name == p[K.pressure] } ?: Pressure.NORMAL,
                keepOn = p[K.keepOn] ?: true, speechLanguage = p[K.speechLanguage],
                sheet = SheetAt.parse(p[K.sheet]), sheetSide = SheetAt.parse(p[K.sheetSide]),
                latest = UpdateRule.decode(p[K.latest]), latestAt = p[K.latestAt],
            )
        }
    }
}
