package com.danielodea.livepad.core

/** The tool, colour and width as stored across restarts: "TOOL,colour,width". Bad values fall back to the defaults. */
data class ToolPrefs(val tool: String = "PEN", val colorIndex: Int = 0, val widthIndex: Float = 1f) {
    fun encode() = "$tool,$colorIndex,$widthIndex"

    companion object {
        private val TOOLS = setOf("PEN", "HIGHLIGHTER", "ERASER", "EXAMINE")

        fun decode(s: String?, colors: Int, widths: Int): ToolPrefs {
            val d = ToolPrefs()
            val parts = s?.split(',') ?: return d
            if (parts.size != 3) return d
            val tool = parts[0].takeIf { it in TOOLS } ?: d.tool
            val c = parts[1].toIntOrNull()?.takeIf { it in 0 until colors } ?: d.colorIndex
            val w = parts[2].toFloatOrNull()?.takeIf { it >= 0f && it <= widths - 1 } ?: d.widthIndex
            return ToolPrefs(tool, c, w)
        }
    }
}
