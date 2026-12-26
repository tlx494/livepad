package com.danielodea.livepad.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** What the app is made of and under which licence: `assets/licences/licences.json`, made by `android/tools/licences.py`. */
@Serializable
data class Licences(val parts: List<Part>, val texts: List<String>) {
    /** [where]: "app" open source in the app, "google" under Google's own terms at [url], "inside" open source inside those. */
    @Serializable
    data class Part(val name: String, val version: String, val licence: String, val where: String, val text: Int, val url: String? = null) {
        val about get() = listOf(version, licence).filter { it.isNotEmpty() }.joinToString(", ")
    }

    val openSource get() = parts.count { it.where != "google" }
    val groups get() = parts.groupBy { it.where }.toList()

    fun textOf(part: Part): String? = texts.getOrNull(part.text)

    companion object {
        const val ASSET = "licences/licences.json"
        private val json = Json { ignoreUnknownKeys = true }

        fun parse(text: String): Licences? = runCatching { json.decodeFromString<Licences>(text) }.getOrNull()

        /** The paragraphs of a text: some are long, and only those on the screen get laid out. */
        fun pieces(text: String): List<String> = text.trimEnd().split(Regex("\n(?:[ \t]*\n)+"))
    }
}
