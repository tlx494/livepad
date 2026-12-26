package com.danielodea.livepad.core

import com.danielodea.livepad.protocol.Option
import com.danielodea.livepad.protocol.Round

/** A page's rounds for the history view: newest first, ready options by slot, the one under the ink marked. */
object History {
    data class Entry(val option: Option, val picked: Boolean)
    data class Item(val roundId: String, val t: Long, val mode: String, val options: List<Entry>)

    fun build(rounds: List<Round>, pickedOptionId: String?): List<Item> =
        rounds.sortedByDescending { it.t }
            .map { r ->
                Item(r.id, r.t, r.mode, r.options.filter { it.status == "ready" && it.image != null }
                    .sortedBy { it.slot }.map { Entry(it, it.id == pickedOptionId) })
            }
            .filter { it.options.isNotEmpty() }

    /** Rounds from the server's history plus the live state's copies; the live copy wins (it is newer). */
    fun merge(fetched: List<Round>, live: List<Round>): List<Round> {
        val byId = LinkedHashMap<String, Round>()
        for (r in fetched) byId[r.id] = r
        for (r in live) byId[r.id] = r
        return byId.values.sortedByDescending { it.t }
    }
}
