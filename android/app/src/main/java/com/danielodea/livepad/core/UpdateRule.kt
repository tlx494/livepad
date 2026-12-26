package com.danielodea.livepad.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject

/** A version of the phone app, as the page on the web names it. */
@Serializable
data class AppVersion(val versionCode: Int, val versionName: String, val url: String = "")

/** Whether to look for a newer version, and what is one (docs/reports/round8-r.md, section 6). Nothing downloads by itself. */
object UpdateRule {
    const val SOURCE = "https://danielodea.com/livepad/version.json"
    const val PAGE = "https://danielodea.com/livepad/"
    const val EVERY_MS = 24 * 60 * 60 * 1000L

    private val json = Json { ignoreUnknownKeys = true }

    /** Opening Settings looks at most once a day. A clock set back counts as due. */
    fun due(now: Long, last: Long?): Boolean = last == null || now - last >= EVERY_MS || now < last

    /** What the file says about the phone app; null for anything that is not that file. */
    fun read(text: String): AppVersion? = runCatching {
        json.decodeFromJsonElement(AppVersion.serializer(), json.parseToJsonElement(text).jsonObject.getValue("android"))
    }.getOrNull()?.takeIf { it.versionCode > 0 && it.versionName.isNotBlank() }

    fun newer(found: AppVersion?, installed: Int): AppVersion? = found?.takeIf { it.versionCode > installed }

    /** Where the line leads: a page of LivePad's own, whatever the file says. */
    fun page(v: AppVersion): String = v.url.takeIf { it.startsWith(PAGE) } ?: PAGE

    fun encode(v: AppVersion): String = json.encodeToString(AppVersion.serializer(), v)
    fun decode(s: String?): AppVersion? = s?.let { runCatching { json.decodeFromString(AppVersion.serializer(), it) }.getOrNull() }
}
