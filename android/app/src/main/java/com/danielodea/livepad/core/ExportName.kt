package com.danielodea.livepad.core

import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

/** File name for an exported page: LivePad-<title>-p<n>[-ink|-image]-<yyyyMMdd-HHmmss>.png. */
object ExportName {
    private val FMT = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss")

    fun of(title: String, pageNumber: Int, layers: String, at: LocalDateTime): String {
        val slug = title.trim().replace(Regex("[^A-Za-z0-9]+"), "-").trim('-').take(40).trim('-')
        val parts = buildList {
            add("LivePad")
            if (slug.isNotEmpty()) add(slug)
            add("p$pageNumber")
            if (layers != "all") add(layers)
            add(FMT.format(at))
        }
        return parts.joinToString("-") + ".png"
    }
}
