package com.danielodea.livepad.core

/**
 * What shows beside a picture that does not fill its tile: paper beside a sketch on paper, the panel's tile colour
 * beside a picture (white bars beside it glare in the dark). True when most of the border of the picture is white
 * paper; [at] gives the colour (ARGB) of a pixel. The computer has the same rule in web/src/logic/tile.ts.
 */
fun paperEdges(w: Int, h: Int, at: (Int, Int) -> Int): Boolean {
    var paper = 0
    var all = 0
    fun look(x: Int, y: Int) {
        val c = at(x, y)
        all++
        if (minOf(c shr 16 and 0xFF, c shr 8 and 0xFF, c and 0xFF) >= 252) paper++
    }
    for (x in 0 until w step maxOf(1, w / 24)) { look(x, 0); look(x, h - 1) }
    for (y in 0 until h step maxOf(1, h / 24)) { look(0, y); look(w - 1, y) }
    return paper * 2 > all
}
