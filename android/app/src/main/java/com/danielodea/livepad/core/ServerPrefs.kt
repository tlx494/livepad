package com.danielodea.livepad.core

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

/** The Mac's global settings (`ServerSettings` in protocol.md v1.1), read loosely so unknown or missing fields never break the screen. */
data class ServerPrefs(
    val options: Int = 3,
    val warmOnOpen: Boolean = true,
    val capSessionAud: Double = 3.0,
    val capDayAud: Double = 8.0,
    val penIdleMs: Int = 1000,
    val secondGpu: Boolean = false,
    val speechCleanup: Boolean = true,
) {
    /** The fields that differ from [old], as a partial body for `PUT /api/settings`. */
    fun diff(old: ServerPrefs): JsonObject = buildJsonObject {
        if (options != old.options) put("options", options)
        if (warmOnOpen != old.warmOnOpen) put("warmOnOpen", warmOnOpen)
        if (capSessionAud != old.capSessionAud) put("capSessionAud", capSessionAud)
        if (capDayAud != old.capDayAud) put("capDayAud", capDayAud)
        if (penIdleMs != old.penIdleMs) put("penIdleMs", penIdleMs)
        if (secondGpu != old.secondGpu) put("secondGpu", secondGpu)
        if (speechCleanup != old.speechCleanup) put("speechCleanup", speechCleanup)
    }

    companion object {
        fun from(o: JsonObject): ServerPrefs {
            val d = ServerPrefs()
            fun p(k: String) = o[k] as? JsonPrimitive
            return ServerPrefs(
                options = p("options")?.intOrNull ?: d.options,
                warmOnOpen = p("warmOnOpen")?.booleanOrNull ?: d.warmOnOpen,
                capSessionAud = p("capSessionAud")?.doubleOrNull ?: d.capSessionAud,
                capDayAud = p("capDayAud")?.doubleOrNull ?: d.capDayAud,
                penIdleMs = p("penIdleMs")?.doubleOrNull?.toInt() ?: d.penIdleMs,
                secondGpu = p("secondGpu")?.booleanOrNull ?: d.secondGpu,
                speechCleanup = p("speechCleanup")?.booleanOrNull ?: d.speechCleanup,
            )
        }
    }
}
